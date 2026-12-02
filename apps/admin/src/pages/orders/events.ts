// What an order's timeline events say, in words: the order page's timeline and the Issues log share them.
import { label, taka } from '../../lib/format.ts';
import { editedText } from './EditOrderDialog.tsx';

export const RETURN_KIND: Record<string, string> = { wrong_item: 'Wrong product sent', damaged: 'Arrived damaged', unwanted: 'Customer return', exchange: 'Exchange asked for' };
export const STAGE_NAME: Record<string, string> = { to_confirm: 'To confirm', in_production: 'In production', to_pack: 'To pack', to_ship: 'Packed', courier_booked: 'Courier booked',
  in_transit: 'In transit', delivered: 'Delivered', returning: 'Coming back', settled: 'Settled', closed: 'Closed', flagged: 'Flagged' };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function describeEvent(kind: string, d: Record<string, any>): string {
  switch (kind) {
      case 'note': return d.text;
      case 'payment': return `Payment ${taka(d.amount)} by ${d.method}${d.reference ? ` (${d.reference})` : ''}`;
      case 'refund': return `Refund ${taka(d.amount)}`;
      case 'courier_booked': return `Booked with ${label(d.courier)} · ${d.tracking_code ?? d.consignment_id}`;
      case 'delivered': return `Delivered${d.cod_collected ? `, ${taka(d.cod_collected)} collected` : ''}`;
      case 'flag_added': return `Flagged: ${label(d.type)}${d.note ? `, ${d.note}` : ''}`;
      case 'cancelled': return `Cancelled${d.reason ? `: ${d.reason}` : ''}`;
      case 'sent_back': return `${d.reason === 'denied' ? 'Customer denies ordering' : 'Refused at the door'}: coming back${d.kept ? `, ${taka(d.kept)} paid and kept` : ''}${d.advance_kept ? ` · ${taka(d.advance_kept)} advance kept` : ''}${d.blocked ? ' · number blocked' : ''}`;
      case 'exchanged': return `Exchange: replacement #${d.replacement_display_id}`;
      case 'return_requested': return `Return started: ${d.units} unit${d.units > 1 ? 's' : ''}${RETURN_KIND[d.kind] ? ` (${RETURN_KIND[d.kind].toLowerCase()})` : ''}`;
      case 'return_received': return d.parcel ? `Parcel received back${d.then === 'resend' ? ', to send again' : ''}` : `Return received${d.damaged ? ', written off as damaged' : ', back on the shelf'}`;
      case 'return_cancelled': return 'Return called off: it isn\'t coming back';
      case 'credited': return `${taka(d.amount)} taken off what they owe${d.note ? ` (${String(d.note).toLowerCase()})` : ''}`;
      case 'held': return `Put on hold${d.reason ? `: ${d.reason}` : ''}`;
      case 'released': return 'Hold released';
      case 'delivery_timing': return d.timing === 'early' ? 'Delivery: early' : d.timing === 'later' ? `Delivery: later${d.date ? `, not before ${d.date}` : ''}` : d.timing === 'on_date' ? `Delivery: on ${d.date}` : 'Delivery: as usual';
      case 'compensated': return `Compensated ${taka(d.amount)}, taken off what they owe`;
      case 'flag_resolved': return `✓ Issue solved${d.note ? `: ${d.note}` : ''}`;
      case 'returning': return `Coming back${d.reason ? `: ${d.reason}` : ''}`;
      case 'edited': return `Edited: ${editedText(d.fields)}${d.total_to !== undefined ? ` · total ${taka(d.total_from)} → ${taka(d.total_to)}` : ''}`;
      case 'items_edited': return `Items changed · total ${taka(d.total)}`;
      default: return label(kind);
  }
}
