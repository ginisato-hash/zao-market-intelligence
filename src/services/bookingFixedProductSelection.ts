import type {BookingRenderedDomSignals,BookingPriceCandidate} from './bookingRenderedDomProbe';
import {deriveBookingRateCell,directionalBookingReceipt,type BookingRateCellCapture} from './bookingRateCellEvidence';
import type {PanelProduct} from './marketTwoPersonCurve';
/** Uses only the already captured exact public row. No click/select/booking, no changing products to obtain a price. */
export function selectFixedTwoPersonSignals(original:BookingRenderedDomSignals,capture:BookingRateCellCapture|null,product:PanelProduct|null,finalBlock:string|null,finalVerified:boolean,documentStatus?:200){
 if(product===null)return selectObservedListing(original,capture,finalBlock,finalVerified,documentStatus);
 const absent=(reason:string)=>({signals:{...original,primaryPriceCandidate:null,priceCandidates:[],originalPriceNumeric:null,priceDiscountDetected:false},status:reason});
 if(!capture||finalBlock!==null||!finalVerified||capture.propertySlug!==product.sourcePropertyId||product.source!=='booking'||product.standardProduct.maxAdults!==null&&product.standardProduct.maxAdults<2)return absent('FIXED_PRODUCT_CAPTURE_UNVERIFIED');
 const cells=capture.cells.filter(c=>{const s=c.blockId.split('_');return s[0]===product.productId&&s[1]===product.ratePlanId;});
 if(cells.length!==1)return absent('FIXED_PRODUCT_NOT_OBSERVED');
 const cell=cells[0]!,d=deriveBookingRateCell(capture,cell);
 if(capture.problems.length||!d.tupleAndProductBound||d.currentDisplayedJpy===null)return absent('FIXED_PRODUCT_PRICE_UNVERIFIED');
 const price:BookingPriceCandidate={rawText:'￥'+d.currentDisplayedJpy,numericValue:d.currentDisplayedJpy,contextBeforeAfter:cell.priceText,
  candidateTypeGuess:'total_tax_included',roleGuess:'effective_price',blockGuess:'main_room_card'};
 return {signals:{...original,primaryPriceCandidate:price,priceCandidates:[price],originalPriceNumeric:d.prePromotionPlanJpy,priceDiscountDetected:d.prePromotionPlanJpy!==null,
  primaryRoomName:cell.roomName,primaryRoomCardText:cell.roomText,primaryOccupancyHint:cell.occupancyText,primaryBedHint:cell.roomText,noUsableRoomPriceReason:null},status:'FIXED_PRODUCT_PRICE_SELECTED'};
}

// Discovery has no fixed product. Prefer the original quote if it can be
// reproduced, otherwise use the first independently admissible displayed row
// in evidence order. Do not transfer terms, prices or taxes between cards.
function selectObservedListing(original:BookingRenderedDomSignals,capture:BookingRateCellCapture|null,block:string|null,verified:boolean,documentStatus?:200){
 const unchanged={signals:original,status:'NO_VERIFIED_PUBLIC_REPLACEMENT'};
 const preview=original.primaryPriceCandidate;
 if(!capture||block!==null||!verified||!original.loaded||documentStatus!==200||!['200','202'].includes(String(original.httpStatus))||
   original.captchaOrSecurityDetected||original.notFoundDetected||original.soldOutOrUnavailableDetected)return unchanged;
 if(preview&&directionalBookingReceipt(capture,preview.numericValue,original.primaryRoomName,original.primaryRoomCardText))
  return {signals:original,status:'ORIGINAL_PUBLIC_ROW'};
 for(const cell of capture.cells){
  const d=deriveBookingRateCell(capture,cell),amount=d.currentDisplayedJpy;
  if(!amount||!directionalBookingReceipt(capture,amount,cell.roomName,cell.roomText))continue;
  const price:BookingPriceCandidate={rawText:cell.priceRoleText!,numericValue:amount,contextBeforeAfter:cell.priceText,
   candidateTypeGuess:d.tax==='DISPLAYED_TAX_FEES_INCLUDED'?'total_tax_included':'unknown',
   roleGuess:'effective_price',blockGuess:'main_room_card'};
  return {signals:{...original,primaryPriceCandidate:price,priceCandidates:[price],originalPriceNumeric:d.prePromotionPlanJpy,
    priceDiscountDetected:d.prePromotionPlanJpy!==null,primaryRoomName:cell.roomName,primaryRoomCardText:cell.roomText,
    primaryOccupancyHint:cell.occupancyText,primaryBedHint:cell.roomText,noUsableRoomPriceReason:null},status:'OBSERVED_PUBLIC_ROW'};
 }
 return unchanged;
}
