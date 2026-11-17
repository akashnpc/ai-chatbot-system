// Builds REAL documents (valid multi-page PDF, DOCX with headings/lists/tables, plain text) for pipeline tests.
import { PDFDocument, StandardFonts } from "pdf-lib";
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";

function wrap(text, width) {
  const words = text.split(" ");
  const lines = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > width) {
      lines.push(line);
      line = w;
    } else line = (line + " " + w).trim();
  }
  if (line) lines.push(line);
  return lines;
}

/** pages: [[{ h: "Heading", size?, p: "paragraph text" | b: ["bullet", ...] }, ...], ...] */
export async function makePdf(pages, { footer = true } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  pages.forEach((items, n) => {
    const page = pdf.addPage([595, 842]);
    let y = 780;
    for (const it of items) {
      if (it.h) {
        const size = it.size || 18;
        page.drawText(it.h, { x: 50, y, size, font: bold });
        y -= size + 14;
      }
      if (it.p) {
        for (const line of wrap(it.p, 88)) {
          page.drawText(line, { x: 50, y, size: 11, font });
          y -= 15;
        }
        y -= 12;
      }
      if (it.b) {
        for (const b of it.b) {
          const lines = wrap(b, 80);
          lines.forEach((line, i) => {
            page.drawText(i === 0 ? `- ${line}` : `  ${line}`, { x: 60, y, size: 11, font });
            y -= 15;
          });
        }
        y -= 12;
      }
    }
    if (footer) page.drawText(`Northwind Labs - Confidential - ${n + 1}`, { x: 50, y: 30, size: 9, font });
  });
  return Buffer.from(await pdf.save());
}

export async function makeDocx() {
  const cell = (t, bold = false) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: t, bold })] })] });
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "Employee Handbook", heading: HeadingLevel.HEADING_1 }),
          new Paragraph("This handbook describes working conditions at Northwind Labs. It applies to all full-time employees."),
          new Paragraph({ text: "Leave Policy", heading: HeadingLevel.HEADING_2 }),
          new Paragraph("Employees accrue paid vacation every month. Unused vacation may be carried over, up to a limit shown below."),
          new Table({
            rows: [
              new TableRow({ children: [cell("Tenure", true), cell("Vacation days per year", true), cell("Carry-over limit", true)] }),
              new TableRow({ children: [cell("0-2 years"), cell("18"), cell("5 days")] }),
              new TableRow({ children: [cell("3-5 years"), cell("22"), cell("8 days")] }),
              new TableRow({ children: [cell("6+ years"), cell("26"), cell("10 days")] }),
            ],
          }),
          new Paragraph({ text: "Remote Work", heading: HeadingLevel.HEADING_2 }),
          new Paragraph("Remote work is allowed under the following conditions:"),
          new Paragraph({ text: "Manager approval is required before working remotely for more than three days.", bullet: { level: 0 } }),
          new Paragraph({ text: "A reliable internet connection and a secure workspace are mandatory.", bullet: { level: 0 } }),
          new Paragraph({ text: "Core hours are 10:00 to 16:00 in the local time zone.", bullet: { level: 0 } }),
        ],
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

export const NORTHWIND_PAGES = [
  [
    { h: "Northwind Labs Annual Report 2025", size: 22 },
    { p: "Northwind Labs builds low-power sensors for agriculture. This report summarises the financial year ended 31 December 2025. Dr. Priya Raman served as chief executive officer throughout the year." },
    { h: "Letter from the CEO", size: 16 },
    { p: "2025 was a year of disciplined growth. We shipped the Terra-2 soil sensor to 14 countries. Our team grew from 62 to 91 people, and customer retention reached 94 percent." },
  ],
  [
    { h: "Financial Results", size: 16 },
    { h: "Revenue", size: 13 },
    { p: "Total revenue grew 18 percent to 4.2 million dollars, driven by sensor subscriptions in Brazil and India. Hardware sales contributed 2.9 million dollars and subscriptions contributed 1.3 million dollars." },
    { h: "Costs", size: 13 },
    { p: "Operating costs rose to 3.1 million dollars, mainly because of hiring and the expansion of the Pune manufacturing site. Research spending was 0.8 million dollars." },
  ],
  [
    { h: "Risks and Outlook", size: 16 },
    { p: "The main risk is dependence on a single chip supplier located in Taiwan. A supply interruption of more than eight weeks would delay shipments. We are qualifying a second supplier, expected to be ready by the third quarter of 2026." },
    { h: "Outlook for 2026", size: 13 },
    { b: ["Launch the Terra-3 sensor in March 2026.", "Open a sales office in Nairobi.", "Reach 6 million dollars in revenue."] },
  ],
];

export const NOTES_TXT = `# Office Move Notes

The Northwind Labs team moves to the new Pune office on 3 March 2026. The new address is 14 Lake Road, Baner.

## Parking

Visitor parking is available on level B2. Employees must register their vehicle with the front desk.

## IT checklist

- Return old access cards
- Test the new Wi-Fi network named NW-Secure
- Label every monitor and keyboard
`;
