// Double approval cards in words: what the call does, for which client and month, each changed field as before -> after with people's names. Pure: no
// React, no SDK, tested in plain Node.
//
// Where the words come from:
//   the call      the pending approval's own text (`approval.pending` row `command`): the server and tool line and the exact arguments Hermes will send.
//                 Nothing else decides what the call does, and a card whose arguments cannot be read in full (cut off, not JSON) is not drawn.
//   the names     what Double itself returned to read tools in this Desktop (`tool.complete` of get_end_close, list_users, list_clients, list_tasks, ...):
//                 a "name book" of id -> name. A Desktop plugin cannot call a tool, so an id no read has named shows as "user 31137 (name not found)".
//                 An id two reads named differently is never named either.
//   before        the close (or user) as get_end_close / list_end_closes / list_users last returned it. Not known = "(current not known)".
import { safeText } from '../qbo-change-sets/model.js'

export const DOUBLE_SERVER = 'double'
const DBL_MAX_NAMES = 20000
const DBL_MAX_RESULT = 2_000_000
const DBL_LIST_SHOWN = 8

const dblIsObj = value => !!value && typeof value === 'object' && !Array.isArray(value)
const dblIsId = value => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) || (typeof value === 'string' && /^[0-9]{1,18}$/.test(value))
const dblText = (value, limit = 160) => safeText(typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value, limit)

// -- the approval text -----------------------------------------------------------------------------------------------------------
// The Estmere plain card (core patch 0002): "Server: double    Tool: <tool>" ... "Arguments:\n<json>". The stock card: "MCP tool '<tool>' on UNTRUSTED
// server 'double' wants to run. ... \n\nArguments:\n<json>". Both put the arguments last, as Hermes's indented JSON (cut at 1200 characters with
// "... [arguments truncated]", which then does not parse: not drawn).
const DBL_PLAIN_LINE = /^Server: double {4}Tool: ([a-z0-9_]{1,80})$/m
const DBL_STOCK_LINE = /^MCP tool '([a-z0-9_]{1,80})' on UNTRUSTED server 'double' wants to run\./m

/** `{tool, args}` for a pending approval of a Double call, or null (another server, no arguments, arguments that are not whole JSON). */
export function parseDoubleApproval(command) {
  if (typeof command !== 'string' || command.length > 20000) return null

  const tool = (command.match(DBL_PLAIN_LINE) || command.match(DBL_STOCK_LINE) || [])[1]

  if (!tool) return null

  const at = command.lastIndexOf('\nArguments:\n')

  if (at < 0) return null

  const raw = command.slice(at + '\nArguments:\n'.length)

  if (/\[arguments truncated\]\s*$/.test(raw) || /⟨\+\d+ whitespace chars⟩/.test(raw)) return null

  try {
    const args = JSON.parse(raw)

    return dblIsObj(args) ? { args, raw, tool } : null
  } catch {
    return null
  }
}

// -- the name book -----------------------------------------------------------------------------------------------------------------
// One book per Desktop window. Kinds: user, client, contact, status (a close status id -> its label), close (endCloseId -> {clientId, month, fields}).
export function createNameBook() {
  const names = new Map() // `${kind}:${id}` -> name | null (two reads disagreed)
  const closes = new Map() // id -> {clientId, monthDate, status, reason, preparer, reviewer, manager, dueDate}
  const users = new Map() // id -> {name, email, role, phoneNumber}

  const put = (kind, id, name) => {
    if (!dblIsId(id) || typeof name !== 'string' || !name.trim()) return

    const key = `${kind}:${String(id)}`
    const clean = dblText(name, 120)

    names.set(key, names.has(key) && names.get(key) !== clean ? null : clean)

    if (names.size > DBL_MAX_NAMES) names.delete(names.keys().next().value)
  }

  return {
    put,
    name: (kind, id) => (dblIsId(id) ? names.get(`${kind}:${String(id)}`) ?? null : null),
    putClose: (id, record) => dblIsId(id) && closes.set(String(id), record),
    close: id => (dblIsId(id) ? closes.get(String(id)) ?? null : null),
    putUser: (id, record) => dblIsId(id) && users.set(String(id), record),
    user: id => (dblIsId(id) ? users.get(String(id)) ?? null : null),
    size: () => names.size + closes.size
  }
}

/** The JSON values a tool result carries: Hermes's live envelope `{"result": "<json>"}`, the stored `<untrusted_tool_result>` block, plain JSON. */
function dblPayloads(result, depth = 0, out = []) {
  if (depth > 4 || out.length > 8) return out

  if (typeof result === 'string') {
    if (result.length > DBL_MAX_RESULT) return out

    const start = result.startsWith('<untrusted_tool_result') ? result.indexOf('\n\n') + 2 : 0
    const end = start > 0 ? result.lastIndexOf('\n</untrusted_tool_result>') : result.length
    const text = result.slice(start, end > start ? end : result.length).trim()

    if (!/^[[{]/.test(text)) return out

    try {
      return dblPayloads(JSON.parse(text), depth + 1, out)
    } catch {
      return out
    }
  }

  if (dblIsObj(result) && Object.keys(result).length <= 3 && (typeof result.result === 'string' || dblIsObj(result.structuredContent))) {
    if (dblIsObj(result.structuredContent)) out.push(result.structuredContent)
    else dblPayloads(result.result, depth + 1, out)

    return out
  }

  if (dblIsObj(result) || Array.isArray(result)) out.push(result)

  return out
}

const DBL_USER_TOOLS = /(^|_)(list_users|get_user)$/
const DBL_CLIENT_TOOLS = /(^|_)(list_clients|get_client)$/
const DBL_CONTACT_TOOLS = /(^|_)(list_contacts|get_contact)$/
const DBL_STATUS_TOOLS = /(^|_)list_end_close_statuses$/
const DBL_CLOSE_TOOLS = /(^|_)(get_end_close|list_end_closes)$/

const dblPerson = value => (dblIsObj(value) && dblIsId(value.userId) ? String(value.userId) : value === null ? null : undefined)

/** Learn names (and closes) from one Double read result. `tool` is the tool's full name (`mcp__double__list_users`) or its bare name. */
export function learnFrom(book, tool, result) {
  if (typeof tool !== 'string' || !/^(mcp__double__|mcp__estie__estmere_double_)/.test(tool)) return 0

  const bare = tool.replace(/^mcp__double__/, '')
  let seen = 0
  const walk = (node, depth) => {
    if (depth > 8 || seen > DBL_MAX_NAMES) return

    if (Array.isArray(node)) {
      for (const item of node.slice(0, 5000)) walk(item, depth + 1)

      return
    }

    if (!dblIsObj(node)) return

    seen += 1

    // Pairs any Double read carries: {userId, userName} (assignees), {assignedTo, assignedToName}, {clientId, clientName}, Estie's snake_case.
    if (dblIsId(node.userId) && typeof node.userName === 'string') book.put('user', node.userId, node.userName)
    if (dblIsId(node.assignedTo) && typeof node.assignedToName === 'string') book.put('user', node.assignedTo, node.assignedToName)
    if (dblIsId(node.clientId) && typeof node.clientName === 'string') book.put('client', node.clientId, node.clientName)
    if (dblIsId(node.client_id) && typeof node.client_name === 'string') book.put('client', node.client_id, node.client_name)
    if (dblIsId(node.user_id) && typeof node.user_name === 'string') book.put('user', node.user_id, node.user_name)

    // Records of the read tools' own kind: {id, name}.
    if (dblIsId(node.id) && depth <= 3) {
      const name = typeof node.name === 'string' ? node.name : [node.firstName, node.lastName].filter(v => typeof v === 'string' && v.trim()).join(' ')

      if (DBL_USER_TOOLS.test(bare) && name && ('email' in node || 'role' in node)) {
        book.put('user', node.id, name)
        book.putUser(node.id, { email: node.email ?? null, name, phoneNumber: node.phoneNumber ?? null, role: node.role ?? null })
      } else if (DBL_CLIENT_TOOLS.test(bare) && name && ('platform' in node || 'closeFrequency' in node || 'assignees' in node || 'archivedAt' in node)) {
        book.put('client', node.id, name)
      } else if (DBL_CONTACT_TOOLS.test(bare) && name) {
        book.put('contact', node.id, name)
      } else if (DBL_STATUS_TOOLS.test(bare) && (typeof node.name === 'string' || typeof node.label === 'string')) {
        book.put('status', node.id, node.name || node.label)
      }

      if (DBL_CLOSE_TOOLS.test(bare) && dblIsId(node.clientId) && typeof node.monthDate === 'string') {
        book.putClose(node.id, {
          clientId: String(node.clientId),
          dueDate: node.dueDate ?? null,
          manager: dblPerson(node.manager),
          monthDate: node.monthDate,
          preparer: dblPerson(node.preparer),
          reason: node.reason ?? null,
          reviewer: dblPerson(node.reviewer),
          status: node.status ?? null
        })
      }
    }

    // Close statuses can be keyed by their id string ("waitingOnClient") rather than a number.
    if (DBL_STATUS_TOOLS.test(bare) && typeof node.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(node.id) && typeof (node.name || node.label) === 'string') {
      book.put('status', `s${node.id}`, node.name || node.label)
    }

    for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value, depth + 1)
  }

  for (const payload of dblPayloads(result)) walk(payload, 0)

  return seen
}

// -- words -----------------------------------------------------------------------------------------------------------------------------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "11-2026" / "2026-11" / "202611" -> "November 2026"; anything else as written. */
export function monthWords(value) {
  const text = typeof value === 'string' ? value : ''
  const m = text.match(/^(\d{1,2})-(\d{4})$/) || text.match(/^(\d{4})-(\d{1,2})(?:-\d{2})?$/) || text.match(/^(\d{4})(\d{2})$/)

  if (!m) return dblText(text, 40)

  const [month, year] = m[1].length === 4 ? [Number(m[2]), m[1]] : [Number(m[1]), m[2]]

  return month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${year}` : dblText(text, 40)
}

/** "waitingOnClient" -> "Waiting on client"; "close_only" -> "Close only". */
export function humanize(value) {
  const words = String(value)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()

  return dblText(words.charAt(0).toUpperCase() + words.slice(1), 80)
}

const LABELS = {
  assignedToContactIds: 'Assigned to',
  bankFeedTransactionId: 'Bank transaction',
  bankFeedTransactionIds: 'Bank transactions',
  ccContactIds: 'Cc contacts',
  ccUserIds: 'Cc team',
  clientId: 'Client',
  clientIds: 'Clients',
  closeFrequency: 'Closes',
  dueDate: 'Due date',
  endCloseId: 'Close',
  isMFAEnabled: 'Two-factor sign-in',
  message: 'Message',
  selectedAccounts: 'Client access',
  selectedBranchIds: 'Branches',
  sourceClientId: 'From client',
  taggedUserIds: 'Tagged',
  targetClientId: 'To client',
  transactionExternalId: 'Transaction',
  userId: 'User',
  workflowType: 'Workflow'
}
export const labelOf = key => LABELS[key] || (/[a-z]Ids$/.test(key) ? `${humanize(key.slice(0, -3))}s` : humanize(key))

const USER_KEYS = new Set(['preparer', 'reviewer', 'manager', 'userId'])
const USER_LIST_KEYS = new Set(['taggedUserIds', 'ccUserIds'])
const CLIENT_KEYS = new Set(['clientId', 'sourceClientId', 'targetClientId'])
const CLIENT_LIST_KEYS = new Set(['clientIds', 'selectedAccounts'])
const CONTACT_KEYS = new Set(['contactId'])
const CONTACT_LIST_KEYS = new Set(['assignedToContactIds', 'ccContactIds'])

const named = (book, kind, id) => {
  if (id === null) return 'nobody'

  const name = book.name(kind, id)

  return name ? name : `${kind} ${dblText(String(id), 30)} (name not found)`
}

const clientWords = (book, id) => named(book, 'client', id)
const possessive = name => (name.endsWith('s') ? `${name}'` : `${name}'s`)

/** "Acme Painting LLC's November 2026 close", from what get_end_close returned for that close; or "close 3981219 (details not found)". */
function closeWords(book, endCloseId) {
  const close = book.close(endCloseId)

  if (!close) return { client: null, month: null, phrase: `close ${dblText(String(endCloseId), 30)} (details not found)` }

  const client = clientWords(book, close.clientId)
  const month = monthWords(close.monthDate)
  const found = !/\(name not found\)$/.test(client)

  return { client, month, phrase: found ? `${possessive(client)} ${month} close` : `the ${month} close of ${client}` }
}

const statusWords = (book, value) => (value === null ? 'none' : book.name('status', `s${value}`) || book.name('status', value) || humanize(value))

/** One argument as the card shows it: words, ids turned into names; a value that is not a plain thing is shown as compact JSON. */
export function valueWords(book, key, value) {
  if (value === undefined) return ''
  if (USER_KEYS.has(key)) return dblIsId(value) || value === null ? named(book, 'user', value) : dblText(JSON.stringify(value))
  if (CLIENT_KEYS.has(key)) return dblIsId(value) ? clientWords(book, value) : dblText(JSON.stringify(value))
  if (CONTACT_KEYS.has(key)) return dblIsId(value) ? named(book, 'contact', value) : dblText(JSON.stringify(value))

  const listKind = USER_LIST_KEYS.has(key) ? 'user' : CLIENT_LIST_KEYS.has(key) ? 'client' : CONTACT_LIST_KEYS.has(key) ? 'contact' : null

  if (listKind && Array.isArray(value)) {
    const shown = value.slice(0, DBL_LIST_SHOWN).map(id => (dblIsId(id) ? named(book, listKind, id) : dblText(JSON.stringify(id), 60)))

    return value.length ? shown.join(', ') + (value.length > DBL_LIST_SHOWN ? ` and ${value.length - DBL_LIST_SHOWN} more` : '') : 'none'
  }

  if (key === 'endCloseId' && dblIsId(value)) return closeWords(book, value).phrase
  if (key === 'status') return statusWords(book, value)
  if (key === 'monthDate') return monthWords(value)
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (value === null) return 'cleared'
  if (typeof value === 'string' && /^[a-z]+(?:[A-Z_][a-z0-9]+)+$/.test(value)) return humanize(value) // enum-like ids: close_only, waitingOnClient
  if (typeof value === 'string' || typeof value === 'number') return dblText(String(value), 400)
  if (Array.isArray(value) && value.every(v => typeof v === 'number' || typeof v === 'string')) {
    if (!value.length) return 'none'

    const shown = value.slice(0, DBL_LIST_SHOWN).map(v => dblText(String(v), 40)).join(', ')

    return `${value.length > 1 ? `${value.length}: ` : ''}${shown}${value.length > DBL_LIST_SHOWN ? ` and ${value.length - DBL_LIST_SHOWN} more` : ''}`
  }

  return dblText(JSON.stringify(value), 300)
}

const joinWords = items => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const clientOf = (book, args) => (dblIsId(args.clientId) ? clientWords(book, args.clientId) : null)

// -- the cards -------------------------------------------------------------------------------------------------------------------------
// A described call: {sentence, client, month, changes: [{key, label, before?, after}], rows: [{key, label, value}], tone}. `changes` are fields with a
// before -> after; `rows` are the other arguments. Every argument the call sends is in one of the two (the card shows every field; the raw arguments
// are in the collapsed details as well).

const CLOSE_PEOPLE = ['preparer', 'reviewer', 'manager']

function describeUpdateEndClose(book, args) {
  const { client, month, phrase } = closeWords(book, args.endCloseId)
  const close = book.close(args.endCloseId)
  const changes = []
  const rows = []

  for (const [key, value] of Object.entries(args)) {
    if (key === 'endCloseId') continue

    const field = key in (close || {}) ? key : null
    const before = close && field ? close[field] : undefined
    const label = labelOf(key)
    const words = v => valueWords(book, key, v)

    changes.push({ after: words(value), before: before === undefined ? '(current not known)' : words(before), key, label, same: before !== undefined && String(before) === String(value) })
  }

  const people = changes.filter(c => CLOSE_PEOPLE.includes(c.key))
  const onePerson = people.length > 0 && people.length === changes.length && new Set(people.map(c => String(args[c.key]))).size === 1
  const who = onePerson ? people[0].after : ''
  const roles = joinWords(people.map(c => c.label.toLowerCase()))
  const sentence = onePerson
    ? args[people[0].key] === null
      ? `Leave nobody as the ${roles} on ${phrase} in Double`
      : `Make ${who} the ${roles} on ${phrase} in Double`
    : changes.length
      ? `Change the ${joinWords(changes.map(c => c.label.toLowerCase()))} on ${phrase} in Double`
      : `Save ${phrase} in Double with no fields changed`

  return { changes, client, month, rows, sentence }
}

function describeAddQuestion(book, args) {
  const client = clientOf(book, args) || 'a client'
  const subject = typeof args.subject === 'string' && args.subject.trim() ? ` “${dblText(args.subject, 100)}”` : ''

  return { client, rows: rowsFor(book, args, ['clientId', 'subject', 'message']), sentence: `Send ${client} a question${subject} in Double (the client sees it)`, tone: 'post' }
}

function describeCreateClient(book, args) {
  const name = typeof args.name === 'string' ? `“${dblText(args.name, 100)}”` : 'a client'
  const how = args.workflowType ? ` (${valueWords(book, 'workflowType', args.workflowType).toLowerCase()})` : ''

  return { rows: rowsFor(book, args, ['name', 'workflowType', 'preparer', 'reviewer', 'manager']), sentence: `Add a new client ${name} to Double${how}` }
}

function describeCreateUser(book, args) {
  const name = typeof args.name === 'string' ? dblText(args.name, 100) : 'a new user'
  const email = typeof args.email === 'string' ? ` (${dblText(args.email, 100)})` : ''
  const role = typeof args.role === 'string' ? ` with the ${dblText(args.role, 40)} role` : ''

  return { rows: rowsFor(book, args, ['name', 'email', 'role', 'selectedAccounts']), sentence: `Add ${name}${email} to the firm in Double${role}` }
}

function describeUpdateUser(book, args) {
  const who = dblIsId(args.userId) ? named(book, 'user', args.userId) : 'a Double user'
  const user = book.user(args.userId)
  const changes = Object.entries(args)
    .filter(([key]) => key !== 'userId')
    .map(([key, value]) => {
      const before = user && key in user ? user[key] : undefined

      return { after: valueWords(book, key, value), before: before === undefined ? '(current not known)' : valueWords(book, key, before), key, label: labelOf(key) }
    })

  return { changes, rows: [], sentence: `Change ${possessive(who)} ${changes.length ? joinWords(changes.map(c => c.label.toLowerCase())) : 'details'} in Double` }
}

function describeExclude(book, args) {
  const client = clientOf(book, args) || 'a client'
  const ids = Array.isArray(args.bankFeedTransactionIds) ? args.bankFeedTransactionIds : []
  const sentence =
    args.confirm === true
      ? `Exclude ${plural(ids.length, 'bank transaction')} for ${client} in Double (they will not be posted)`
      : `Check what excluding ${plural(ids.length, 'bank transaction')} for ${client} would do (nothing is excluded: confirm is not set)`

  return { client, rows: rowsFor(book, args, ['clientId', 'bankFeedTransactionIds', 'confirm']), sentence, tone: args.confirm === true ? 'delete' : undefined }
}

// Verb -> words for every other carded Double tool (the same spirit as the runtime's plain card; the card config's wording is not visible here).
const VERBS = {
  add: 'add', apply: 'apply', create: 'add', delete: 'delete', exclude: 'exclude', match: 'match', move: 'move', rename: 'rename', reorder: 'reorder',
  restore: 'restore', set: 'set', update: 'change', upsert: 'add or change', internal: 'run'
}
const NOUN_FIXES = { end_close: 'month-end close', '1099': '1099', bank_feed: 'bank feed', metrics: 'metrics dashboard' }

function describeGeneric(book, tool, args) {
  const words = tool.split('_')
  const verb = VERBS[words[0]] || 'run'
  let noun = words.slice(VERBS[words[0]] ? 1 : 0).join(' ')

  for (const [k, v] of Object.entries(NOUN_FIXES)) noun = noun.replace(k.replace(/_/g, ' '), v)

  const client = clientOf(book, args)
  const close = dblIsId(args.endCloseId) ? closeWords(book, args.endCloseId) : null
  const where = close ? ` on ${close.phrase}` : client ? ` for ${client}` : ''
  const tone = words[0] === 'delete' ? 'delete' : undefined

  return { client: client || close?.client || null, month: close?.month || null, rows: rowsFor(book, args, []), sentence: `${humanize(`${verb} ${noun}`)}${where} in Double`, tone }
}

/** Rows for the arguments, the listed keys first, then every other argument in the call's order (none is left out). */
function rowsFor(book, args, first) {
  const keys = [...first.filter(k => k in args), ...Object.keys(args).filter(k => !first.includes(k))]

  return keys.map(key => ({ key, label: labelOf(key), value: valueWords(book, key, args[key]) }))
}

const DESCRIBE = {
  add_question: describeAddQuestion,
  create_client: describeCreateClient,
  create_user: describeCreateUser,
  exclude_bank_feed_transactions: describeExclude,
  update_end_close: describeUpdateEndClose,
  update_user: describeUpdateUser
}

/** The card for one pending Double call, in words. Never throws: an odd argument is shown as JSON, an unknown id as "(name not found)". */
export function describeDoubleCall(book, tool, args) {
  const fn = DESCRIBE[tool]
  const out = fn ? fn(book, args) : describeGeneric(book, tool, args)
  // The client is said once, in the header line; every other argument stays a row.
  const rows = out.client && dblIsId(args.clientId) ? out.rows.filter(row => row.key !== 'clientId') : out.rows

  return { changes: [], month: null, client: null, tone: undefined, ...out, rows, sentence: `${out.sentence}.`, tool }
}

/** The card as plain text (what the tests and the proof print; the drawn card says the same). */
export function cardText(card) {
  const lines = [card.sentence]
  const where = [card.client ? `Client: ${card.client}` : '', card.month ? `Month: ${card.month}` : ''].filter(Boolean)

  if (where.length) lines.push(where.join(' · '))
  if (card.changes.length) lines.push(card.changes.map(c => `${c.label}: ${c.before} → ${c.after}`).join('; '))

  for (const row of card.rows) lines.push(`${row.label}: ${row.value}`)

  return lines.join('\n')
}
