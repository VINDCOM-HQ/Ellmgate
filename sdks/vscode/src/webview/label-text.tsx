export function LabelText({ text }: { text: string }) {
  return <>{text.split("`").map((piece, index) => index % 2 === 1 ? <code key={index}>{piece}</code> : piece)}</>
}
