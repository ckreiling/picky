// A small Discogs behind a gateway, in memory. All of it is invented.

const STYLES = ["Fusion", "Krautrock", "Samba", "Dub", "Soul", "Soundtrack", "Disco", "Ambient"];
const COUNTRIES = ["Japan", "Germany", "Brazil", "Jamaica", "US", "Italy", "France"];

const albums = Array.from({ length: 240 }, (_, index) => {
  const id = index + 1;
  return {
    id,
    master: id * 1000,
    artist: `Player ${id % 90}`,
    title: `Album ${id}`,
    year: 1970 + (id % 20),
    country: COUNTRIES[id % COUNTRIES.length] ?? "Japan",
    style: STYLES[id % STYLES.length] ?? "Dub",
    label: `Label ${id % 12}`,
  };
});

const inRange = (year: number, range: string | null) => {
  if (range === null) return true;
  const [from = 0, to = 9999] = range.split("-").map(Number);
  return year >= from && year <= to;
};

const search = (params: URLSearchParams) => {
  const is = (value: string, name: string) => params.get(name) === null || params.get(name) === value;
  const size = Number(params.get("per_page"));
  const start = (Number(params.get("page")) - 1) * size;
  return albums
    .filter(
      (album) =>
        is(album.style, "style") &&
        is(album.country, "country") &&
        is(album.label, "label") &&
        is(album.artist, "artist") &&
        inRange(album.year, params.get("year")),
    )
    .slice(start, start + size)
    .map((album) => ({
      id: album.id,
      title: `${album.artist} - ${album.title}`,
      year: `${album.year}`,
      country: album.country,
      master_id: album.master,
      label: [album.label],
      format: ["Vinyl", "LP", "Album"],
      style: [album.style],
      user_data: { in_wantlist: true, in_collection: true },
    }));
};

const release = (id: number) => {
  const album = albums[id - 1];
  return (
    album && {
      id,
      title: album.title,
      artists: [{ id: 5000 + id, name: album.artist }],
      year: album.year,
      country: album.country,
      master_id: album.master,
      labels: [{ name: album.label, catno: `EX-${id}` }],
      formats: [{ name: "Vinyl", descriptions: ["LP", "Album"] }],
      styles: [album.style],
      images: [{ type: "primary", uri: `https://i.discogs.com/${id}.jpg` }],
      videos: [
        {
          uri: `https://www.youtube.com/watch?v=${`${id}`.padStart(11, "x")}`,
          title: album.title,
          duration: 60,
          embed: true,
        },
      ],
      extraartists: [{ id: 100 + (id % 10), name: `Drummer ${id % 10}`, role: "Drums", tracks: "" }],
    }
  );
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const connections = [
  {
    provider: "custom_api",
    upstream_host: "api.discogs.com",
    gateway_base_url: "http://sprite.internal/v1/gateway/custom_api/synthetic",
  },
];

/** Answers like the gateway, and records which paths were asked for. */
export const makeFakeGateway = () => {
  const paths: Array<string> = [];
  const state = { isDown: false };
  const answer = (url: URL) => {
    if (url.pathname === "/v1/gateway/list") return json({ connections, restricted: [] });
    paths.push(url.pathname.replace("/v1/gateway/custom_api/synthetic", ""));
    if (state.isDown) return json({}, 403);
    if (url.pathname.endsWith("/database/search")) return json({ results: search(url.searchParams) });
    const found = release(Number(url.pathname.split("/").at(-1)));
    return found === undefined ? json({}, 404) : json(found);
  };
  const fetch: typeof globalThis.fetch = Object.assign(
    (input: Request | URL | string) =>
      Promise.resolve(answer(new URL(input instanceof Request ? input.url : input))),
    { preconnect: () => undefined },
  );
  return { fetch, paths, state };
};
