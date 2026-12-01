import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { Parser, type EntryData } from "tar";

interface ScanOptions {
  signal: AbortSignal;
  maxMetaEntrySize?: number;
  maxDecompressedBytes?: number;
  maxDecompressionRatio?: number;
}

type ReadBody = (chunk: Uint8Array) => void;

export async function scanTarGzip(
  path: string,
  options: ScanOptions,
  onEntry: (entry: EntryData) => ReadBody | undefined,
): Promise<void> {
  const { signal, maxMetaEntrySize, maxDecompressedBytes, maxDecompressionRatio } = options;
  // Validate the effective archive path before applying host-specific path rules.
  const parser = new Parser({ strict: true, platform: "posix", maxMetaEntrySize });
  const gunzip = createGunzip();
  let decompressed = 0;
  let ended = false;
  let readBody: ReadBody | undefined;

  function readEvents() {
    for (let event = parser.next(); event !== undefined; event = parser.next()) {
      switch (event.type) {
        case "entry":
          readBody = onEntry(event.entry);
          break;
        case "body":
          readBody?.(event.data);
          break;
        case "entryEnd":
          readBody = undefined;
          break;
        case "end":
          ended = true;
          break;
      }
    }
  }

  await pipeline(createReadStream(path), gunzip, async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) {
      const nextSize = decompressed + chunk.length;
      if (maxDecompressedBytes !== undefined && nextSize > maxDecompressedBytes) {
        throw new Error("Tar archive exceeds decompressed byte limit");
      }
      if (maxDecompressionRatio !== undefined && nextSize > gunzip.bytesWritten * maxDecompressionRatio) {
        throw new Error("Tar archive exceeds maximum decompression ratio");
      }
      if (!ended) {
        parser.push(chunk);
        readEvents();
      }
      // The tar parser stops at the first zero block. Keep reading through the
      // gzip trailer so padding is counted and gzip integrity is checked.
      if (ended && chunk.subarray(Math.max(0, parser.offset - decompressed)).some(byte => byte !== 0)) {
        throw new Error("Unexpected data after tar archive end");
      }
      decompressed = nextSize;
    }
    if (!ended) {
      parser.end();
      readEvents();
      if (parser.offset !== decompressed) throw new Error("Incomplete tar archive header");
    }
  }, { signal });
}
