import writeXlsxFile, { mapObjectsToDataRows } from "write-excel-file/browser";

const helperText = [
  `How to Use This Template to Upload New Data`,
  `1. Go to the first tab and delete the example data.`,
  `2. Input your rows of data organized under the appropriate columns. If you're confused about a column name, go to the "Column Info" tab for clarification.`,
  `3. Save the file.`,
  `4. Return to the interface from which you dowloaded this template.`,
  `5. Upload the completed file.`
];

const toCellText = value =>
  value === undefined || value === null || value === ""
    ? undefined
    : String(value);

const textCell = value => ({
  type: String,
  value: toCellText(value)
});

const headerCell = value => ({
  value,
  fontWeight: "bold"
});

const textColumn = (header, getValue) => ({
  header: headerCell(header),
  cell: row => textCell(getValue(row))
});

/**
 * Build the example-upload workbook Blob used by the Uploader download action.
 *
 * The v1 schema API coerced every cell to text and styled headers with
 * `headerStyle`; keep the same sheet names, cell text, bold headers and column
 * width so existing template uploads keep working.
 */
export async function createExampleXlsxBlob(validateAgainstSchema, nameToUse) {
  const dataDictionaryColumns = [
    textColumn("Column Name", f => f.displayName || f.path),
    textColumn("Required?", f => (f.isRequired ? "Required" : "Optional")),
    textColumn("Data Type", f =>
      f.type === "dropdown" ? "text" : f.type || "text"
    ),
    textColumn("Notes", f => f.description),
    textColumn("Example Data", f => f.example || f.defaultValue || "")
  ];

  const mainExampleData = {};
  const fieldsToUse = [
    ...validateAgainstSchema.fields,
    ...(validateAgainstSchema.exampleDownloadFields ?? [])
  ];
  const mainColumns = fieldsToUse.map(f => {
    const fieldName = f.displayName || f.path;
    mainExampleData[fieldName] = f.example || f.defaultValue;
    return textColumn(fieldName, row => row[fieldName]);
  });

  // Reason: force fflate's single-thread zip path so the Electron/Vite renderer
  // never needs to load a worker chunk from write-excel-file.
  return writeXlsxFile(
    [
      {
        data: mapObjectsToDataRows([mainExampleData], mainColumns),
        sheet: nameToUse
      },
      {
        data: mapObjectsToDataRows(fieldsToUse, dataDictionaryColumns),
        sheet: "Column Info"
      },
      {
        data: helperText.map(line => [line]),
        sheet: "Upload Instructions",
        columns: [{ width: 200 }]
      }
    ],
    { worker: false }
  ).toBlob();
}
