import {it,expect} from 'vitest';
import {chromium} from 'playwright';
import {readBookingChannelZero} from '../src/services/bookingChannelInventory';
import {createAnonymousBookingCaptureContext} from '../src/services/bookingProductObservability';

it('binds a single visible notice to the hotel, screens restrictions on both sides and in alerts',async()=>{
 const stay={propertySlug:'synthetic',checkin:'2027-01-15',checkout:'2027-01-16'};
 const url='https://www.booking.com/hotel/jp/synthetic.ja.html?checkin=2027-01-15&checkout=2027-01-16&group_adults=2&group_children=0&no_rooms=1&selected_currency=JPY';
 const notice='現在当サイトでは、2027年1月15日(金)〜2027年1月16日(土)の間にご提供できるこの宿泊施設の空室がありません。';
 const browser=await chromium.launch({headless:true});
 try{
  const context=await createAnonymousBookingCaptureContext(browser,'synthetic'),page=await context.newPage();
  let fulfilled=0,unexpected=0;
  const render=(prefix='',suffix='',main='<p>'+notice+'</p>')=>
   '<html><body><button data-testid="searchbox-dates-container">1月15日(金) — 1月16日(土)</button>'+
   '<button data-testid="occupancy-config">大人2名・子供0名・1部屋</button><h1>synthetic</h1>'+prefix+
   '<section id="availability"><h2>空室状況</h2>'+main+suffix+'</section>'+
   '<h2>選択した日程で予約可能な類似施設</h2><p>残り1室、最低宿泊日数は2泊</p></body></html>';
  await context.route('**/*',r=>{
   if(r.request().url()!==url||fulfilled){unexpected++;return r.abort();}
   fulfilled++;return r.fulfill({status:200,contentType:'text/html;charset=utf-8',body:render()});
  });
  await page.goto(url);
  const first=await readBookingChannelZero(page,stay);
  expect(first).toMatchObject({scope:'OTA_SEARCH_ONLY',physicalInventory:null,review:{kind:'AVAILABILITY_ADJACENT_ALERTS_V1',alertCount:0}});
  expect(await readBookingChannelZero(page,stay)).toEqual(first);
  const variants=[render('<p>最低2泊</p>'),render('<p>ご予約の受付を停止</p>'),
   render('<div role="alert">検索エラー</div>'+'<p>案内</p>'.repeat(950)),
   render('<p aria-hidden="true">'+notice+'</p>'),render('<p style="opacity:0">'+notice+'</p>'),
   render('','<p>空室あり</p>'),render('','<p>2泊以上の予約限定</p>'),render('','<select name="nr_rooms_1"><option>1</option></select>'),
   render('','<p aria-invalid="true">!</p>'),render('','','<p data-testid="property-card">'+notice+'</p>'),
   render('','','<p style="opacity:0">'+notice+'</p>'),render('','','<p>'+notice.replace('15日','16日')+'</p>'),
   render().replace('大人2名','大人1名'),render('','<p>残り1室</p>')];
  for(const [i,html] of variants.entries()){
   await page.setContent(html);expect(await readBookingChannelZero(page,stay),'denial '+i).toBeNull();
  }
  expect([fulfilled,unexpected]).toEqual([1,0]);
 }finally{await browser.close();}
},12000);
