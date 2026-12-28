import type { OwnedRecord } from "./taste.ts";

/**
 * Reads rows of comma-separated values, with quotes, as spreadsheets write
 * them. Returns `undefined` for broken quoting, because everything after it,
 * private notes included, could end up in the wrong field.
 */
const parseCsv = (text: string): ReadonlyArray<ReadonlyArray<string>> | undefined => {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let field = "";
  let state: "closed" | "plain" | "quoted" = "plain";
  const endField = () => {
    row.push(field);
    field = "";
    state = "plain";
  };
  const endRow = () => {
    endField();
    if (row.some((value) => value !== "")) rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index] ?? "";
    if (state === "quoted") {
      if (letter !== '"') field += letter;
      else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else state = "closed";
    } else if (letter === ",") endField();
    else if (letter === "\n" || letter === "\r") endRow();
    else if (state === "closed") return undefined;
    else if (letter === '"' && field === "") state = "quoted";
    else field += letter;
  }
  if (state === "quoted") return undefined;
  endRow();
  return rows;
};

/** Every character that some program writes to end a line. */
const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;

const plain = (name: string) => name.replace(/ \(\d+\)$/, "").trim();

/**
 * Reads a Discogs collection export. Keeps the release, its artist, title and
 * label. Notes, prices, folders, ratings and dates are not kept. Returns
 * `undefined` for a damaged file, and for one without a single record in it.
 */
export const readCollection = (
  csv: string,
): { readonly owned: ReadonlyArray<OwnedRecord>; readonly skippedRows: number } | undefined => {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, "")) ?? [];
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
  // No name has a line break in it. One that does took in the next row, with
  // everything between, so a damaged file could pass private notes off as a title.
  if (rows.some((row) => [id, artist, title, label].some((at) => LINE_BREAK.test(row[at] ?? ""))))
    return undefined;
  const owned = new Map<number, OwnedRecord>();
  let skippedRows = 0;
  for (const row of rows) {
    const releaseId = Number(row[id]);
    const names = { artist: plain(row[artist] ?? ""), title: (row[title] ?? "").trim() };
    // A row of another length has its values in the wrong columns.
    if (
      row.length !== header?.length ||
      !Number.isSafeInteger(releaseId) ||
      releaseId <= 0 ||
      names.artist === "" ||
      names.title === ""
    ) {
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
