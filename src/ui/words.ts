import { PhoneRefused, type PhoneRefusal } from '../core/phone.ts'
import { TillRefused, type TillRefusal } from '../core/till.ts'

const PHONE: Record<PhoneRefusal, string> = {
  expired: 'This purse has expired. Ask the market desk for a new one.',
  'unknown-stall': 'This stall is not in your market.',
  'bad-amount': 'Enter an amount above zero.',
  'over-balance': 'There is not enough left in this purse.',
  'over-limit': 'That is over what this purse can spend at one stall.',
  'till-ahead': 'The till has payments this phone does not remember. Nothing was signed.',
}

const TILL: Record<TillRefusal, string> = {
  'other-stall': 'This payment is for another stall.',
  'unknown-purse': 'This purse is not in your saved list. Update the list when you have signal.',
  expired: 'This purse has expired. Do not accept it.',
  'bad-signature': 'The signature is wrong. Do not accept it.',
  'already-used': 'The till already has this payment. Scan its new code and pay again.',
  'wrong-amount': 'The amount does not match. Scan the till’s new code and pay again.',
  'over-limit': 'This is over the limit. Do not accept it.',
  'unknown-card': 'This card is not in your saved list. Update the list when you have signal.',
  'card-empty': 'This card has no taps left. The till read that from the chip itself.',
  'old-count': 'This card’s count went backwards, so it is not genuine. Do not accept it.',
}

const CONTRACT: Record<string, string> = {
  '#1': 'There is no market with that number.',
  '#2': 'There is no stall with that number.',
  '#3': 'There is no purse with that number.',
  '#11': 'It is too early for a refund. Stalls can still settle.',
  '#12': 'This is already closed.',
  '#8': 'This market already has its maximum number of stalls.',
  '#17': 'This key already backs an open card in this market.',
  '#9': 'The market does not have enough free cover for this.',
}

export function explain(error: unknown): string {
  if (error instanceof PhoneRefused) return PHONE[error.reason]
  if (error instanceof TillRefused) return TILL[error.reason]
  const text = error instanceof Error ? error.message : String(error)
  for (const [code, words] of Object.entries(CONTRACT)) if (text.includes(`Contract, ${code})`)) return words
  if (error instanceof DOMException) return 'No card was read. Hold it to the phone, or plug it in, and try again.'
  if (/network is off|failed to fetch|networkerror/i.test(text)) return 'There is no network. Try again when you have signal.'
  return text.split('\n')[0]!.slice(0, 180) || 'Something went wrong. Try again.'
}
