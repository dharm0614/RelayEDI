import test from "node:test";
import assert from "node:assert/strict";
import zlib from "zlib";
import { parseXlsxRows, looksLikeXlsx } from "../lib/xlsxRows.js";

function zipMember(name, content) {
  const nameBuf = Buffer.from(name);
  const data = Buffer.from(content);
  const compressed = zlib.deflateRawSync(data);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, nameBuf, compressed]);
}

test("xlsx parser maps the first sheet into column objects", () => {
  const shared = `<sst><si><t>item number</t></si><si><t>description</t></si><si><t>pack/size</t></si><si><t>UPC</t></si><si><t>277673</t></si><si><t>JUMEX LATA MANGO</t></si><si><t>16.9oz</t></si><si><t>072878122504</t></si></sst>`;
  const sheet = `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>
    <row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" t="s"><v>6</v></c><c r="D2" t="s"><v>7</v></c></row>
  </sheetData></worksheet>`;
  const buf = Buffer.concat([zipMember("xl/sharedStrings.xml", shared), zipMember("xl/worksheets/sheet1.xml", sheet)]);
  assert.equal(looksLikeXlsx(buf, "items.xlsx"), true);
  const rows = parseXlsxRows(buf);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]["item number"], "277673");
  assert.equal(rows[0].description, "JUMEX LATA MANGO");
  assert.equal(rows[0]["pack/size"], "16.9oz");
  assert.equal(rows[0].UPC, "072878122504");
});
