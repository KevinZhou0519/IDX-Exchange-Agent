// Reads a PDF's text page by page with clawpdf (OpenClaw's PDFium build), for
// the local knowledge build only; the plugin never reads PDFs.
import { openPdf } from "clawpdf";

/** The text of the given pages (1-based, all when omitted), pages separated by form feeds. */
export async function pdfText(path: string, pages?: [first: number, last: number]): Promise<string> {
  await using pdf = await openPdf(path);
  const [first, last] = pages ?? [1, pdf.pageCount];
  const texts: string[] = [];
  for (let n = first; n <= Math.min(last, pdf.pageCount); n++) texts.push(pdf.page(n).text());
  return texts.join("\n\f\n");
}
