export { post, put, useAction, useAsk, useResource, View } from '../../../lib';
import { shortDate } from '../../parts';

export const shortDateOr = (iso: string | null | undefined) => shortDate(iso) ?? '';
export const dateTime = (iso: string) => new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
export const timeOnly = (iso: string) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
