// Reads calendar files (.ics, also called iCalendar), the format of Canvas's
// calendar feed. Only the parts the app uses: each event's id, text and times.

/** A moment in time (milliseconds), or a whole day with no time ('YYYY-MM-DD'). */
export type IcsTime = { ms: number } | { day: string }

export interface IcsEvent {
  uid: string
  summary: string
  description?: string
  location?: string
  url?: string
  start: IcsTime
  end?: IcsTime
}

/** A property line, such as `DTSTART;TZID=America/New_York:20261201T235900`. */
interface Property {
  name: string
  params: Record<string, string>
  value: string
}

/** Long lines are folded onto the next line after a space or tab; this joins them back. */
const unfold = (text: string): string[] =>
  text
    .replace(/\r\n|\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')

function parseLine(line: string): Property | undefined {
  // The value starts after the first colon that isn't inside a quoted parameter.
  let quoted = false
  let colon = -1
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted
    else if (line[i] === ':' && !quoted) {
      colon = i
      break
    }
  }
  if (colon < 0) return undefined
  const [name, ...rawParams] = line.slice(0, colon).split(';')
  const params: Record<string, string> = {}
  for (const param of rawParams) {
    const eq = param.indexOf('=')
    if (eq > 0) params[param.slice(0, eq).toUpperCase()] = param.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) }
}

/** Text values escape commas, semicolons, backslashes and line breaks. */
const unescape = (value: string): string =>
  value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c))

/** Milliseconds for a wall-clock time in an IANA time zone, such as 'America/New_York'. */
function zonedMs(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
  zone: string
): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s)
  const offsetAt = (ms: number): number => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric'
      })
        .formatToParts(new Date(ms))
        .map((p) => [p.type, Number(p.value)])
    )
    return (
      Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - ms
    )
  }
  // Twice, so a time next to a daylight-saving change lands on the right side of it.
  const first = guess - offsetAt(guess)
  return guess - offsetAt(first)
}

function parseTime(prop: Property): IcsTime | undefined {
  const date = prop.value.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (date || prop.params.VALUE === 'DATE') {
    if (!date) return undefined
    return { day: `${date[1]}-${date[2]}-${date[3]}` }
  }
  const m = prop.value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/)
  if (!m) return undefined
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
  if (m[7] === 'Z') return { ms: Date.UTC(y, mo - 1, d, h, mi, s) }
  const zone = prop.params.TZID
  if (zone) {
    try {
      return { ms: zonedMs(y, mo, d, h, mi, s, zone) }
    } catch {
      // An unknown zone name: fall through to this Mac's own time zone.
    }
  }
  return { ms: new Date(y, mo - 1, d, h, mi, s).getTime() }
}

/** The events in a calendar file. Ones without an id or a start are skipped. */
export function parseIcs(text: string): IcsEvent[] {
  const events: IcsEvent[] = []
  let current: Property[] | undefined
  // Parts inside an event, such as a reminder (VALARM), have their own
  // DESCRIPTION and so on; those lines are skipped.
  let nested = 0
  for (const line of unfold(text)) {
    if (current && line.startsWith('BEGIN:')) nested++
    else if (current && nested > 0 && line.startsWith('END:')) nested--
    else if (line === 'BEGIN:VEVENT') current = []
    else if (line === 'END:VEVENT') {
      if (current) {
        const get = (name: string): Property | undefined => current!.find((p) => p.name === name)
        const uid = get('UID')?.value
        const startProp = get('DTSTART')
        const start = startProp && parseTime(startProp)
        if (uid && start) {
          const endProp = get('DTEND')
          const text = (name: string): string | undefined => {
            const value = get(name)?.value
            return value ? unescape(value) : undefined
          }
          events.push({
            uid,
            summary: text('SUMMARY') ?? '',
            description: text('DESCRIPTION'),
            location: text('LOCATION'),
            url: get('URL')?.value,
            start,
            end: endProp && parseTime(endProp)
          })
        }
      }
      current = undefined
    } else if (current && nested === 0) {
      const prop = parseLine(line)
      if (prop) current.push(prop)
    }
  }
  return events
}
