// At most90 raw files, each <=2MiB; one raw file is consumed at a time.
// Retained final-guard projections remain <=32MiB total, each <=2MiB.
// Every raw file remains SHA-bound through final reread. No source/price admission.
export const LISTING_REPORT_FILE_BYTES=2*1024*1024;
export const LISTING_REPORT_TOTAL_BYTES=32*1024*1024;
export const LISTING_REPORT_COUNT=90;
export function consumeListingReportBytes(used:number,next:number):number{
 if(!Number.isSafeInteger(used)||used<0||!Number.isSafeInteger(next)||next<0||next>LISTING_REPORT_FILE_BYTES)throw Error('LISTING_REPORT_FILE_BUDGET');
 if(used>LISTING_REPORT_TOTAL_BYTES-next)throw Error('LISTING_REPORT_TOTAL_BUDGET');
 return used+next;
}

// May discard only the optional request diagnostics before the first report
// is bound. The historical report format and both canonical caps still apply.
export function serializeCollectorJson(value:unknown):string{
 const encode=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
 const full=encode(value);
 const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
 if(Buffer.byteLength(full)<=LISTING_REPORT_FILE_BYTES||!object(value))return full;
 const evidence=value.rate_cell_evidence;
 if(!object(evidence)||evidence.schema!=='ZMI_BOOKING_RATE_CELLS_V1'||!Array.isArray(evidence.captures))return full;
 let omitted=false;
 const captures=evidence.captures.map((row:unknown)=>{
  if(!object(row))return row;
  const copy={...row};
  const protocol=row.protocolPostFetch;
  if(object(protocol)&&object(protocol.currentDocument)&&protocol.currentDocument.schema==='CDP_POST_FETCH_PHASES_V1'){
   const saved={...protocol};delete saved.currentDocument;
   copy.protocolPostFetch=saved;omitted=true;
  }
  const ready=row.initialLoadReadiness;
  if(object(ready)&&object(ready.initialDiagnostics)&&Object.hasOwn(ready.initialDiagnostics,'cohorts')){
   const saved={...ready.initialDiagnostics};delete saved.cohorts;
   copy.initialLoadReadiness={...ready,initialDiagnostics:saved};omitted=true;
  }
  return copy;
 });
 if(!omitted)return full;
 const base={...value,rate_cell_evidence:{...evidence,captures}};
 const marked=encode({...base,requestPhaseDiagnosticsOmitted:'REPORT_BYTE_LIMIT'});
 return Buffer.byteLength(marked)<=LISTING_REPORT_FILE_BYTES?marked:encode(base);
}
