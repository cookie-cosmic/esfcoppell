import ExcelJS, { type CellValue } from 'exceljs';

export async function serializeXlsx(
  sheetName: string,
  headers: string[],
  rows: CellValue[][]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Endless Smiles';
  const worksheet = workbook.addWorksheet(sheetName);
  worksheet.views = [{ state: 'frozen', ySplit: 1 }];
  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(rows.length + 1, 1), column: headers.length },
  };
  worksheet.addRow(headers);
  worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  worksheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF8B1538' },
  };
  worksheet.columns = headers.map((header) => ({
    width: Math.min(36, Math.max(14, header.length + 2)),
  }));
  for (const row of rows) worksheet.addRow(row);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
