import JSZip from "jszip";
import { describe, expect, test } from "vitest";

import { createExampleXlsxBlob } from "./exampleXlsxExport";

const fixtureSchema = {
  name: "Example",
  fields: [
    {
      path: "name",
      displayName: "Name",
      isRequired: true,
      type: "text",
      description: "The name",
      example: "alpha"
    },
    {
      path: "count",
      displayName: "Count",
      type: "number",
      defaultValue: 3,
      description: "How many"
    }
  ],
  exampleDownloadFields: [
    {
      path: "notes",
      displayName: "Notes",
      type: "dropdown",
      example: "hello"
    }
  ]
};

const decodeXml = value =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

function parseSharedStrings(xml) {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(match =>
    [...match[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
      .map(part => decodeXml(part[1]))
      .join("")
  );
}

function parseSheetNames(workbookXml) {
  return [...workbookXml.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map(
    match => decodeXml(match[1])
  );
}

function parseBoldStyles(stylesXml) {
  const fontsBlock =
    stylesXml.match(/<fonts[^>]*>([\s\S]*?)<\/fonts>/)?.[1] ?? "";
  const boldFontIndexes = new Set();
  [...fontsBlock.matchAll(/<font>([\s\S]*?)<\/font>/g)].forEach(
    (match, index) => {
      if (/<b\s*\/>/.test(match[1])) boldFontIndexes.add(index);
    }
  );

  const cellXfsBlock =
    stylesXml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  const boldStyleIndexes = new Set();
  let styleIndex = 0;
  const xfPattern = /<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g;
  for (const match of cellXfsBlock.matchAll(xfPattern)) {
    const fontId = Number(match[0].match(/\bfontId="(\d+)"/)?.[1] ?? "0");
    if (boldFontIndexes.has(fontId)) boldStyleIndexes.add(styleIndex);
    styleIndex += 1;
  }
  return boldStyleIndexes;
}

function parseSheet(sheetXml, sharedStrings) {
  const cells = new Map();
  const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  for (const match of sheetXml.matchAll(cellPattern)) {
    const attributes = match[1];
    const ref = attributes.match(/\br="([A-Z]+\d+)"/)?.[1];
    if (!ref) continue;
    const type = attributes.match(/\bt="([^"]+)"/)?.[1];
    const style = attributes.match(/\bs="(\d+)"/)?.[1];
    const innerXml = match[2] ?? "";
    const rawValue = innerXml.match(/<v>([\s\S]*?)<\/v>/)?.[1];
    const inlineText = innerXml.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1];
    let value;
    if (type === "s" && rawValue !== undefined) {
      value = sharedStrings[Number(rawValue)];
    } else if (inlineText !== undefined) {
      value = decodeXml(inlineText);
    } else if (rawValue !== undefined) {
      value = decodeXml(rawValue);
    }
    cells.set(ref, { value, style });
  }
  return cells;
}

function expectBoldHeader(cells, styles, refs) {
  for (const ref of refs) {
    const cell = cells.get(ref);
    expect(cell?.value, ref).toBeTypeOf("string");
    expect(styles.has(Number(cell?.style)), `${ref} bold style`).toBe(true);
  }
}

describe("createExampleXlsxBlob", () => {
  test("writes the example, data dictionary and instruction sheets as a valid xlsx Blob", async () => {
    const blob = await createExampleXlsxBlob(fixtureSchema, "Example");

    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    expect(blob.size).toBeGreaterThan(0);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const zip = await JSZip.loadAsync(bytes);
    const files = Object.keys(zip.files);
    expect(files).toEqual(
      expect.arrayContaining([
        "xl/workbook.xml",
        "xl/styles.xml",
        "xl/sharedStrings.xml",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
        "xl/worksheets/sheet3.xml"
      ])
    );

    const [
      workbookXml,
      stylesXml,
      sharedStringsXml,
      sheet1Xml,
      sheet2Xml,
      sheet3Xml
    ] = await Promise.all([
      zip.file("xl/workbook.xml").async("string"),
      zip.file("xl/styles.xml").async("string"),
      zip.file("xl/sharedStrings.xml").async("string"),
      zip.file("xl/worksheets/sheet1.xml").async("string"),
      zip.file("xl/worksheets/sheet2.xml").async("string"),
      zip.file("xl/worksheets/sheet3.xml").async("string")
    ]);

    expect(parseSheetNames(workbookXml)).toEqual([
      "Example",
      "Column Info",
      "Upload Instructions"
    ]);

    const sharedStrings = parseSharedStrings(sharedStringsXml);
    const boldStyles = parseBoldStyles(stylesXml);
    expect(boldStyles.size).toBeGreaterThan(0);

    const sheet1 = parseSheet(sheet1Xml, sharedStrings);
    expectBoldHeader(sheet1, boldStyles, ["A1", "B1", "C1"]);
    expect(sheet1.get("A1")?.value).toBe("Name");
    expect(sheet1.get("B1")?.value).toBe("Count");
    expect(sheet1.get("C1")?.value).toBe("Notes");
    expect(sheet1.get("A2")?.value).toBe("alpha");
    expect(sheet1.get("B2")?.value).toBe("3");
    expect(sheet1.get("C2")?.value).toBe("hello");
    expect(boldStyles.has(Number(sheet1.get("A2")?.style))).toBe(false);

    const sheet2 = parseSheet(sheet2Xml, sharedStrings);
    expectBoldHeader(sheet2, boldStyles, ["A1", "B1", "C1", "D1", "E1"]);
    expect([
      sheet2.get("A1")?.value,
      sheet2.get("B1")?.value,
      sheet2.get("C1")?.value,
      sheet2.get("D1")?.value,
      sheet2.get("E1")?.value
    ]).toEqual([
      "Column Name",
      "Required?",
      "Data Type",
      "Notes",
      "Example Data"
    ]);
    expect([
      sheet2.get("A2")?.value,
      sheet2.get("B2")?.value,
      sheet2.get("C2")?.value,
      sheet2.get("D2")?.value,
      sheet2.get("E2")?.value
    ]).toEqual(["Name", "Required", "text", "The name", "alpha"]);
    expect([
      sheet2.get("A3")?.value,
      sheet2.get("B3")?.value,
      sheet2.get("C3")?.value,
      sheet2.get("D3")?.value,
      sheet2.get("E3")?.value
    ]).toEqual(["Count", "Optional", "number", "How many", "3"]);
    expect(sheet2.get("A4")?.value).toBe("Notes");
    expect(sheet2.get("D4")).toBeUndefined();
    expect(sheet2.get("E4")?.value).toBe("hello");

    const sheet3 = parseSheet(sheet3Xml, sharedStrings);
    const instructionLines = [
      "How to Use This Template to Upload New Data",
      "1. Go to the first tab and delete the example data.",
      '2. Input your rows of data organized under the appropriate columns. If you\'re confused about a column name, go to the "Column Info" tab for clarification.',
      "3. Save the file.",
      "4. Return to the interface from which you dowloaded this template.",
      "5. Upload the completed file."
    ];
    expect(
      instructionLines.map((_, index) => sheet3.get(`A${index + 1}`)?.value)
    ).toEqual(instructionLines);
    expect(boldStyles.has(Number(sheet3.get("A1")?.style))).toBe(false);
    expect(sheet3Xml).toMatch(/<col\b[^>]*width="200"/);
  });
});
