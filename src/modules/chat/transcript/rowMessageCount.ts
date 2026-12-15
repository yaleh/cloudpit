/** How many messages a transcript row stands for, from its own `data-transcript-row-messages`. */
export function rowMessageCount(row: HTMLElement): number {
  const declared = Number.parseInt(
    row.querySelector<HTMLElement>('[data-transcript-row-messages]')?.dataset.transcriptRowMessages ?? '1',
    10,
  );
  return Number.isFinite(declared) && declared > 0 ? declared : 1;
}
