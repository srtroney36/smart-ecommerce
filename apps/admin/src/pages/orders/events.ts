// What an order's timeline events say, in words: the order page's timeline and the Issues log share them.
import { label, taka } from '../../lib/format.ts';
import { editedText } from './EditOrderDialog.tsx';

export const RETURN_KIND: Record<string, string> = { wrong_item: 'Wrong product sent', damaged: 'Arrived damaged', unwanted: 'Customer return', exchange: 'Exchange asked for' };
export const STAGE_NAME: Record<string, string> = { to_confirm: 'To confirm', in_production: 'In production', to_pack: 'To pack', to_ship: 'Packed', courier_booked: 'Courier booked',
  in_transit: 'In transit', delivered: 'Delivered', returning: 'Coming back', settled: 'Settled', closed: 'Closed', flagged: 'Flagged' };

// A step's events, named short (for "Reverted: …").
const STEP_NAME: Record<string, string> = { placed: 'placed', confirmed: 'confirmed', packed: 'packed', courier_booked: 'courier booking', shipped: 'dispatched',
  delivered: 'delivered', settled: 'settled', cancelled: 'cancelled', completed: 'completed', returning: 'coming back', return_received: 'received back',
  return_requested: 'return', exchanged: 'exchange', credited: 'money off', refund: 'refund', payment: 'payment', flag_added: 'flag', flag_resolved: 'issue solved',
  flag_reopened: 'flag reopened', sent_back: 'sent back', parcel_cancelled: 'unpacked', held: 'hold', released: 'hold released', edited: 'edit',
  production_started: 'production started', production_ready: 'production ready', units_dropped: 'units taken off', wrong_item_recorded: 'wrong product',
  return_cancelled: 'return called off', allocated: 'stock allocated', delivery_timing: 'delivery timing' };

// A parcel booked with a courier, cancelled here: the booking is still there.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const bookingLeft = (d: Record<string, any>) => (d.booking_left?.length
  ? ` · still booked with ${d.booking_left.map((b: { courier: string; consignment_id: string }) => `${label(b.courier)} (${b.consignment_id})`).join(', ')}: cancel it there` : '');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function describeEvent(kind: string, d: Record<string, any>): string {
  switch (kind) {
      case 'note': return d.text;
      case 'payment': return `Payment ${taka(d.amount)} by ${d.method}${d.reference ? ` (${d.reference})` : ''}`;
      case 'refund': return `Refund ${taka(d.amount)}`;
      case 'courier_booked': return `Booked with ${label(d.courier)} · ${d.tracking_code ?? d.consignment_id}`;
      case 'delivered': return `Delivered${d.cod_collected ? `, ${taka(d.cod_collected)} collected` : ''}`;
      case 'flag_added': return `Flagged: ${label(d.type)}${d.note ? `, ${d.note}` : ''}`;
      case 'cancelled': return `Cancelled${d.reason ? `: ${d.reason}` : ''}${bookingLeft(d)}`;
      case 'parcel_cancelled': return `Unpacked${bookingLeft(d)}`;
      case 'sent_back': return `${d.reason === 'denied' ? 'Didn\'t receive it' : d.reason === 'cancelled' ? 'Cancelled while with the courier' : 'Refused at the door'}: coming back${d.kept ? `, ${taka(d.kept)} paid and kept` : ''}${d.advance_kept ? ` · ${taka(d.advance_kept)} advance kept` : ''}${d.blocked ? ' · number blocked' : ''}`;
      case 'exchanged': return `Exchange: replacement #${d.replacement_display_id}`;
      case 'return_requested': return `Return started: ${d.units} unit${d.units > 1 ? 's' : ''}${RETURN_KIND[d.kind] ? ` (${RETURN_KIND[d.kind].toLowerCase()})` : ''}`;
      case 'return_received': {
        const bad = typeof d.damaged === 'number' ? d.damaged : d.damaged ? 1 : 0;
        const cond = bad ? `, ${typeof d.damaged === 'number' ? `${bad} ` : ''}written off as damaged` : ', back on the shelf';
        return d.parcel ? `Parcel received back${cond}${d.then === 'resend' ? ' · to send again' : ''}` : `Return received${cond}`;
      }
      case 'wrong_item_recorded': return `Wrong product sent: stock put right (${d.units} unit${d.units === 1 ? '' : 's'})`;
      case 'return_cancelled': return 'Return called off: it isn\'t coming back';
      case 'credited': return `${taka(d.amount)} taken off what they owe${d.note ? ` (${String(d.note).toLowerCase()})` : ''}`;
      case 'held': return `Put on hold${d.reason ? `: ${d.reason}` : ''}`;
      case 'released': return 'Hold released';
      case 'delivery_timing': return d.timing === 'early' ? 'Delivery: early' : d.timing === 'later' ? `Delivery: later${d.date ? `, not before ${d.date}` : ''}` : d.timing === 'on_date' ? `Delivery: on ${d.date}` : 'Delivery: as usual';
      case 'compensated': return `Compensated ${taka(d.amount)}, taken off what they owe`;
      case 'flag_resolved': return `✓ Issue solved${d.note ? `: ${d.note}` : ''}`;
      case 'returning': return `Coming back${d.reason ? `: ${d.reason}` : ''}${d.cod_reversed ? ` · the ${taka(d.cod_reversed)} cash on delivery wasn't collected after all` : ''}`;
      case 'edited': return `Edited: ${editedText(d.fields)}${d.total_to !== undefined ? ` · total ${taka(d.total_from)} → ${taka(d.total_to)}` : ''}`;
      case 'tracking_sent': case 'invoice_sent': {
        const via = [d.sms === 'sent' && 'SMS', d.inbox === 'sent' && 'chat'].filter(Boolean).join(' and ');
        return `${kind === 'invoice_sent' ? 'Invoice' : 'Tracking link'} ${via ? `sent by ${via}` : 'not sent (no SMS or chat)'}`;
      }
      case 'units_dropped': return `${d.units} unit${d.units === 1 ? '' : 's'} came back and were taken off the order (${taka(d.amount)} off the bill)`;
      case 'undone': return d.step === 'delivered' ? `Delivery undone (a mis-click)${d.cod_removed ? `: ${taka(d.cod_removed)} cash taken off` : ''}` : 'Dispatch undone (a mis-click): back on the shelf, packed';
      case 'reverted': return `↶ Reverted: ${(d.undid ?? []).filter((k: string) => !['note', 'tracking_sent', 'invoice_sent'].includes(k)).map((k: string) => STEP_NAME[k] ?? label(k)).join(', ') || 'a change'}${d.replacement_deleted?.length ? ` · replacement #${d.replacement_deleted.join(', #')} deleted` : ''}${bookingLeft(d)}`;
      case 'items_edited': return `Items changed · total ${taka(d.total)}`;
      default: return label(kind);
  }
}
