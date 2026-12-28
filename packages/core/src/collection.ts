import type { OwnedRecord } from "./taste.ts";

/** Reads rows of comma-separated values, with quotes, as spreadsheets write them. */
const parseCsv = (text: string): ReadonlyArray<ReadonlyArray<string>> => {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let field = "";
  let quoted = false;
  const endRow = () => {
    row.push(field);
    if (row.some((value) => value !== "")) rows.push(row);
    row = [];
    field = "";
  };
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index] ?? "";
    if (quoted) {
      if (letter !== '"') field += letter;
      else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else quoted = false;
    } else if (letter === '"') quoted = true;
    else if (letter === ",") {
      row.push(field);
      field = "";
    } else if (letter === "\n") endRow();
    else if (letter !== "\r") field += letter;
  }
  endRow();
  return rows;
};

const plain = (name: string) => name.replace(/ \(\d+\)$/, "").trim();

/**
 * Reads a Discogs collection export. Keeps the release, its artist, title and
 * label. Notes, prices, folders, ratings and dates are not kept. Returns
 * `undefined` for a file without a single record in it.
 */
export const readCollection = (
  csv: string,
): { readonly owned: ReadonlyArray<OwnedRecord>; readonly skippedRows: number } | undefined => {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, ""));
  const column = (name: string) =>
    header?.findIndex((title) => title.trim().toLowerCase() === name.toLowerCase()) ?? -1;
  const [id, artist, title, label] = [
    column("release_id"),
    column("Artist"),
    column("Title"),
    column("Label"),
  ];
  if (id === undefined || artist === undefined || title === undefined || label === undefined)
    return undefined;
  if (id < 0 || artist < 0 || title < 0) return undefined;
  const owned = new Map<number, OwnedRecord>();
  let skippedRows = 0;
  for (const row of rows) {
    const releaseId = Number(row[id]);
    const names = { artist: plain(row[artist] ?? ""), title: (row[title] ?? "").trim() };
    if (!Number.isSafeInteger(releaseId) || releaseId <= 0 || names.artist === "" || names.title === "") {
      skippedRows += 1;
      continue;
    }
    // Several labels are joined with commas. The first is the one on the spine.
    const firstLabel = plain((row[label] ?? "").split(",")[0] ?? "");
    owned.set(releaseId, { releaseId, ...names, label: firstLabel === "" ? null : firstLabel });
  }
  // Nothing usable is a damaged file, not an empty shelf. It must not replace a good list.
  return owned.size === 0 ? undefined : { owned: [...owned.values()], skippedRows };
};
