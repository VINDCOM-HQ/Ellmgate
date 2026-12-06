export type OutgoingMail = {
  readonly from: string
  readonly replyTo: string | null
  readonly to: readonly string[]
  readonly subject: string
  readonly text: string
}

export type MessageStamp = {
  readonly now: Date
  readonly messageId: string
}

export class MailHeaderRefused extends Error {
  constructor(readonly field: string) {
    super(`The ${field} header holds a line break, control character or unsafe address and was refused`)
    this.name = "MailHeaderRefused"
  }
}

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
const ADDRESS_SHAPE = /^[^\s<>"(),;:[\]\\@]+@[^\s<>"(),;:[\]\\@]+$/
const MESSAGE_ID_SHAPE = /^[A-Za-z0-9._-]{1,128}$/
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/
const BASE64_LINE = 76

function headerValue(field: string, value: string): string {
  if (CONTROL_CHARACTER.test(value)) throw new MailHeaderRefused(field)
  return value
}

function address(field: string, value: string): string {
  const checked = headerValue(field, value)
  if (!ADDRESS_SHAPE.test(checked) || !PRINTABLE_ASCII.test(checked)) throw new MailHeaderRefused(field)
  return checked
}

export function envelopeAddress(field: string, value: string): string {
  return address(field, value)
}

export function encodeHeaderText(value: string): string {
  if (PRINTABLE_ASCII.test(value)) return value
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`
}

function domainOf(addressValue: string): string {
  return addressValue.slice(addressValue.lastIndexOf("@") + 1)
}

function rfc5322Date(now: Date): string {
  return now.toUTCString().replace(/GMT$/, "+0000")
}

function wrapped(encoded: string): string {
  const lines = Array.from({ length: Math.ceil(encoded.length / BASE64_LINE) }, (_, index) =>
    encoded.slice(index * BASE64_LINE, (index + 1) * BASE64_LINE),
  )
  return lines.join("\r\n")
}

function normalisedBody(text: string): string {
  const crlf = text.replace(/\r\n|\r|\n/g, "\r\n")
  return crlf.endsWith("\r\n") ? crlf : `${crlf}\r\n`
}

export function buildMessage(mail: OutgoingMail, stamp: MessageStamp): string {
  const from = address("From", mail.from)
  const to = mail.to.map((recipient) => address("To", recipient))
  const replyTo = mail.replyTo === null ? null : address("Reply-To", mail.replyTo)
  const subject = encodeHeaderText(headerValue("Subject", mail.subject))
  if (!MESSAGE_ID_SHAPE.test(stamp.messageId)) throw new MailHeaderRefused("Message-ID")
  const headers = [
    `From: ${from}`,
    `To: ${to.join(", ")}`,
    ...(replyTo === null ? [] : [`Reply-To: ${replyTo}`]),
    `Subject: ${subject}`,
    `Date: ${rfc5322Date(stamp.now)}`,
    `Message-ID: <${stamp.messageId}@${domainOf(from)}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
  ]
  const body = wrapped(Buffer.from(normalisedBody(mail.text), "utf8").toString("base64"))
  return `${headers.join("\r\n")}\r\n\r\n${body}\r\n`
}

export function dotStuff(data: string): string {
  return data
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n")
}
