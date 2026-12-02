import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { extractTarStream, parseTarFiles } from "../../packages/ingestion/src/github-client.js";

const blockSize = 512;

interface TarEntry {
  name: string;
  content: Buffer;
  type?: string;
}

const tarEntry = ({ name, content, type = "0" }: TarEntry): Buffer => {
  const header = Buffer.alloc(blockSize);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let checksum = 0;
  for (const byte of header) {
    checksum += byte;
  }
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");

  const padding = Buffer.alloc(Math.ceil(content.length / blockSize) * blockSize - content.length);
  return Buffer.concat([header, content, padding]);
};

const tarArchive = (...entries: TarEntry[]): Buffer => {
  return Buffer.concat([...entries.map(tarEntry), Buffer.alloc(blockSize * 2)]);
};

describe("GitHub TAR archive parsing", () => {
  it("parseTarFiles strips the archive root and preserves file bytes", () => {
    const source = Buffer.from([0x00, 0x7f, 0xff, 0x41]);
    const archive = tarArchive(
      { name: "project-main/src/data.bin", content: source },
      { name: "project-main/src", content: Buffer.alloc(0), type: "5" }
    );

    const files = parseTarFiles(archive);

    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe("src/data.bin");
    expect(files[0]?.size).toBe(source.length);
    expect(files[0]?.content).toEqual(source);
  });

  it("parseTarFiles handles GNU long filename records", () => {
    const longPath = `project-main/src/${"nested/".repeat(15)}handler.ts`;
    const content = Buffer.from("export const handler = true;\n");
    const archive = tarArchive(
      {
        name: "././@LongLink",
        content: Buffer.from(`${longPath}\0`),
        type: "L"
      },
      { name: "project-main/placeholder", content }
    );

    const files = parseTarFiles(archive);

    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe(longPath.replace("project-main/", ""));
    expect(files[0]?.content.toString("utf8")).toBe(content.toString("utf8"));
  });

  it("extractTarStream streams files and skips entries exceeding maxFileBytes", async () => {
    const small = Buffer.from("export const ok = true;\n");
    const huge = Buffer.alloc(1024, 0x41);
    const archive = tarArchive(
      { name: "repo-main/src/ok.ts", content: small },
      { name: "repo-main/src/huge.ts", content: huge }
    );

    const files = await extractTarStream(Readable.from(archive), 256);

    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe("src/ok.ts");
    expect(files[0]?.content.toString("utf8")).toBe(small.toString("utf8"));
  });
});
