// Both optional caches use bounded reads. Reject truncated and oversized
// responses before the caller can use a partial or unrelated asset.
export async function decodeSized(response: Response, size: number, packed: boolean) {
  const stream = packed ? response.body!.pipeThrough(new DecompressionStream('gzip')) : response.body!;
  const reader = stream.getReader();
  const out = new Uint8Array(size);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > size - offset) {
      await reader.cancel();
      throw Error('Oversized cache entry');
    }
    out.set(value, offset);
    offset += value.length;
  }
  if (offset !== size) throw Error('Truncated cache entry');
  return out;
}

export async function matchesSha256(data: Uint8Array, expected: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === expected;
}
