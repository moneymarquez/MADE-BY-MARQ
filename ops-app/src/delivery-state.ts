/* eslint-disable @typescript-eslint/no-explicit-any */
import { label } from './lib';
/** A delivery's status in words, for the Outbound panel and Client updates. */
export const deliveryState = (d: any): string => {
  switch (d.status) {
    case 'draft': return 'Draft, waiting for approval';
    case 'approved': return d.last_error ? `Approved, not sent. ${d.last_error}` : 'Approved, not sent yet';
    case 'queued': return 'Approved, queued to send';
    case 'sent': return 'Handed to the email provider';
    case 'provider_confirmed': return 'Delivered (confirmed by the email provider)';
    case 'failed': return `Failed${d.last_error ? `: ${d.last_error}` : ''}`;
    case 'blocked': return `Blocked${d.last_error ? `: ${d.last_error}` : ''}`;
    case 'cancelled': return 'Cancelled';
    default: return label(d.status);
  }
};
