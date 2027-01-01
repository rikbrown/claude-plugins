export type Letter = { from: string; text: string }

// Reads the output of frameMail in the session-mail plugin. That escapes each `<mail` and `</mail` in a body, so only a
// real frame starts a letter.
export function readLetters(prompt: string): Letter[] {
  return [...prompt.matchAll(/^<mail from="([^"]*)"[^>]*>\n([^]*?)\n<\/mail>/gm)].map(([, from = '', body = '']) => ({
    from,
    text: body.replace(/&lt;(?=\/?mail\b)/gi, '<'),
  }))
}
