// Writing YAML back the way the file had it. The yaml library prints every
// flow collection one way, `{ a: 1 }` or `{a: 1}`, so when the console edits
// one key of a file, the rest follows the file's own habit: otherwise a
// one-line change shows up as a diff of every `[x]` in the file.

/** Whether the file pads its flow collections: `[ a ]` rather than `[a]`.
 *  A file with none (or a tie) gets the library's default, padded. */
export function padsFlow(text: string): boolean {
  const padded = (text.match(/[[{] \S/g) ?? []).length
  const tight = (text.match(/[[{][^\s\]}]/g) ?? []).length
  return padded >= tight
}

/** toString options for writing back a file that was `text`. */
export const styleOf = (text: string) => ({ lineWidth: 0, flowCollectionPadding: padsFlow(text) })
