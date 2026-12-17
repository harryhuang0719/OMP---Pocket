// Synthetic only. Never read source files from a real user's workspace.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";

export function tinyPdf(updated = false) {
  const content = (title: string, n: number) => {
    const stream =
      "0.94 0.96 0.97 rg 0 0 420 580 re f\n0.08 0.11 0.18 rg 32 470 356 75 re f\n1 1 1 rg BT /F1 19 Tf 51 510 Td (" +
      title +
      ") Tj ET\n1 .84 .05 rg 32 462 356 8 re f\n0.17 0.21 0.32 rg BT /F1 12 Tf 32 420 Td (POCKET  /  SAMPLE 0" +
      n +
      ") Tj ET\n" +
      [118, 184, 144, 226, 110]
        .map(
          (v, i) =>
            "0.15 0.29 0.41 rg " +
            (42 + i * 69) +
            " 144 53 " +
            v * (n === 2 ? (updated ? 1.34 : 0.63) : 1) +
            " re f",
        )
        .join("\n") +
      "\n";
    return "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream";
  };
  const page = (n: number) =>
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 580] /Resources << /Font << /F1 7 0 R >> >> /Contents " +
    n +
    " 0 R >>";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page(5),
    page(6),
    content("Import quality", 1),
    content(updated ? "Reviewed sample" : "Review notes", 2),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.5\n",
    refs = ["0000000000 65535 f "];
  objs.forEach((o, i) => {
    refs.push(String(pdf.length).padStart(10, "0") + " 00000 n ");
    pdf += i + 1 + " 0 obj\n" + o + "\nendobj\n";
  });
  const pos = pdf.length;
  return (
    pdf +
    "xref\n0 " +
    refs.length +
    "\n" +
    refs.join("\n") +
    "\ntrailer\n<< /Size " +
    refs.length +
    " /Root 1 0 R >>\nstartxref\n" +
    pos +
    "\n%%EOF\n"
  );
}
export function artifacts(temp: string, updated = false) {
  mkdirSync(temp, { recursive: true, mode: 0o700 });
  const put = (s: string, b: string | Uint8Array) => writeFileSync(join(temp, s), b, { mode: 0o600 });
  put("Review.pdf", tinyPdf(updated));
  put(
    "Table.csv",
    updated
      ? "类别,名称,状态,金额,备注\n样例,项目 A,确认日已补录,1280,测试\n"
      : '类别,名称,状态,金额,备注\n样例,项目 A,已核对,1280,"文字, 带逗号"\n样例,项目 B,确认中,600,下一轮\n',
  );
  put("代码.ts", "const total = records.reduce((a,b) => a + b.value, 0);");
  put("Note.md", "## Preview\n\n<img src='https://example.invalid/leak'>\n\n- only text\n- 不执行脚本");
  put(
    "Report.pptx",
    zipSync({
      "ppt/slides/slide1.xml": strToU8("<slide><p><t>First page</t></p></slide>"),
      "ppt/slides/slide2.xml": strToU8(
        '<slide><spTree><sp><spPr><xfrm><off x="0" y="0"/><ext cx="12192000" cy="1600000"/></xfrm><solidFill><srgbClr val="192338"/></solidFill></spPr>' +
          '<txBody><bodyPr anchor="ctr"/><p><r><rPr sz="3200" b="1"><solidFill><srgbClr val="FFFFFF"/></solidFill></rPr><t>' +
          (updated ? "Updated sample" : "Second page") +
          '</t></r></p></txBody></sp><graphicFrame><xfrm><off x="560000" y="2450000"/><ext cx="11100000" cy="2700000"/></xfrm>' +
          "<tbl><tr><tc><txBody><p><t>Year</t></p></txBody></tc><tc><txBody><p><t>Value</t></p></txBody></tc></tr><tr><tc><txBody><p><t>2026</t></p></txBody></tc><tc><txBody><p><t>" +
          (updated ? "178" : "123") +
          "</t></p></txBody></tc></tr></tbl></graphicFrame></spTree></slide>",
      ),
    }),
  );
  put(
    "Book.xlsx",
    zipSync({
      "xl/sharedStrings.xml": strToU8("<sst><si><t>synthetic</t></si></sst>"),
      "xl/worksheets/sheet1.xml": strToU8(
        '<sheet><row><c r="A1" t="s"><v>0</v></c><c r="C1">' +
          (updated ? "<f>25+32</f><v>57</v>" : "<f>10+32</f><v>42</v>") +
          "</c></row></sheet>",
      ),
      "xl/worksheets/sheet2.xml": strToU8('<sheet><row><c r="A1"><v>93</v></c></row></sheet>'),
    }),
  );
  put("Read.docx", zipSync({ "word/document.xml": strToU8("<body><p><t>Read only text</t></p></body>") }));
  put(
    "Broken.docx",
    zipSync({
      "word/document.xml": strToU8(
        '<!DOCTYPE body [<!ENTITY a SYSTEM "file:///blocked">]><body><p><t>&a;</t></p></body>',
      ),
    }),
  );
  put("never.html", "<script>throw Error('no')</script>");
}
