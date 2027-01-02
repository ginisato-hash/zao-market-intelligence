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
  const fullWidth=notice.replaceAll('(','（').replaceAll(')','）').replace('〜','～');
  await page.setContent(render().replace(notice,fullWidth));
  expect(await readBookingChannelZero(page,stay)).toMatchObject({scope:'OTA_SEARCH_ONLY',physicalInventory:null});
  for(const invalid of ['当館の休業日です','人数：3〜4','宿泊人数: 3 - 5','人数：1〜2は宿泊不可','宿泊人数：大人１～４の場合はご利用いただけません','人数：二は宿泊対象外','人数：2以下は宿泊不可','人数：3 guests','利用人数：1 person','人数：大人2 子供人数：1','子ども人数：不明','お子様人数：2名','幼児人数：０～１','人数：2 guests以下は宿泊不可','人数：2 guests未満限定','人数：3 adults','人数：2 children','人数：3 people','子供の人数：1名','人数：2 子供人数：0.5','子供人数：0名は受付不可','人数：3 adults～4 adults','人数：2人以上4人以下は宿泊不可','人数=２以上のご利用はお断り','利用人数は3未満の宿泊は不可','人数:一より多い場合は宿泊禁止','人数:二～四名以下は宿泊不可','人数：要確認','人数：１〜','利用人数：不明','宿泊人数:大人3','人数:2,3','人数：２以外限定']){
   await page.setContent(render('',invalid).replace(notice,fullWidth));
   expect(await readBookingChannelZero(page,stay),invalid).toBeNull();
  }
  const typed=(time:string,title:string)=>render().replace('1月15日(金) — 1月16日(土)',
   '<span data-testid="date-display-field-start" title="'+title+'"><time datetime="'+time+'">1月15日(金)</time></span> — <span data-testid="date-display-field-end">1月16日(土)</span>');
  await page.setContent(typed('2027-01-15','2027年1月15日(金)'));
  expect(await readBookingChannelZero(page,stay)).toMatchObject({scope:'OTA_SEARCH_ONLY',physicalInventory:null});
  const checks=[];
  for(const html of [typed('2026-01-15',''),typed('2027-01-15','2026年1月15日'),render('','少なくとも2泊の滞在が必要です')]){
   await page.setContent(html);
   checks.push(await readBookingChannelZero(page,stay)===null);
  }
  expect(checks).toEqual([true,true,true]);
  // Booking can nest the notice in #availability while the same hotel's
  // quantity picker lives in a sibling under the outer availability panel.
  const nested=(sibling:string)=>render().replace('<section id="availability">',
   '<section id="hp_availability_style_changes">'+sibling+'<section id="availability">')
   .replace('</section>','</section></section>');
  const room='<select name="nr_rooms_9"><option>1</option></select>';
  await page.setContent(nested('<div hidden>'+room+'</div>'));
  expect(await readBookingChannelZero(page,stay)).toMatchObject({scope:'OTA_SEARCH_ONLY',physicalInventory:null});
  for(const conflict of [room,'<button data-testid="room-quantity-select">1</button>',
   '<div id="hprt-table"><div data-block-id="ab">1</div></div>',
   '<div data-testid="availability-table"><div data-room-id="ab">1</div></div>',
   '<div aria-hidden="true">'+room+'</div>']){
   await page.setContent(nested(conflict));
   expect(await readBookingChannelZero(page,stay),'nested availability conflict '+conflict).toBeNull();
  }
  await page.setContent(nested('<div id="room-picker"></div>'));
  await page.locator('#room-picker').evaluate((el,html)=>{el.attachShadow({mode:'open'}).innerHTML=html},room);
  expect(await readBookingChannelZero(page,stay),'visible shadow picker').toBeNull();
  await page.setContent(nested(''));
  expect(await readBookingChannelZero(page,stay)).toEqual(first);
  const variants=[render('<p>最低2泊</p>'),render('<p>ご予約の受付を停止</p>'),
   render(room),render().replace('</body>',room+'</body>'),
   render('<div role="alert">検索エラー</div>'+'<p>案内</p>'.repeat(950)),
   render('<p aria-hidden="true">'+notice+'</p>'),render('<p style="opacity:0">'+notice+'</p>'),
   render('','<p>空室あり</p>'),render('','<p>2泊以上の予約限定</p>'),render('','<select name="nr_rooms_1"><option>1</option></select>'),
   render('','<p aria-invalid="true">!</p>'),render('','','<p data-testid="property-card">'+notice+'</p>'),
   render('','','<p style="opacity:0">'+notice+'</p>'),render('','','<p>'+notice.replace('15日','16日')+'</p>'),
   render().replace('大人2名','大人1名'),render('','<p>残り1室</p>'),
   ...['1名のみ','2泊のみ','宿泊は連続2泊に限ります','３人様だけ','一泊に限定','シングルユースのみ',
    'ご利用は１人に限る','2名様のご宿泊に限り','2 nights only','1 guest only','当館は1名様専用です','1室あたり大人1名まで','1泊でのご利用は不可','お一人様専用','最大宿泊人数は１名',
    '２ 名 様 で の ご宿泊はできません','2名様でのご予約は不可','1名限定','3名様からのご利用','日帰り専用',
    'シングルユース限定','1泊のみのご宿泊はお断り','1泊の予約は受付不可','2名利用不可','大人1人まで',
    'Single occupancy only','Maximum occupancy: 1 adult', 'one-night stays are not permitted', 'min. 2 guests']
    .map(s=>render('','<p>'+s+'</p>')),
   ...['残室数：1室','空室数 ２','予約可能室数は：1室','販売可能客室数2室','残り1室','残り １ 部屋','残室：1','空室が1室あります','空きがあと2部屋','空室は残り１部屋です',
    '最低でも２泊','現在販売しておりません','当日のご予約は承れません','販売期間外です','まだ受付が始まっていません',
    'ご予約を受け付けておりません','ご利用人数ではご宿泊いただけません'].map(s=>render('<p>'+s+'</p>'))];
  for(const [i,html] of variants.entries()){
   await page.setContent(html);expect(await readBookingChannelZero(page,stay),'denial '+i).toBeNull();
  }
  await page.setContent(render());
  for(const extra of ['&lang=ja','&lang=ja&nflt=room','&room1=A','&ADULTS=1','&checkout_month=2',
    '&group_adults=2','&lang=ja&lang=en','&something=unknown','#filter=single']){
   await page.evaluate(u=>history.replaceState({},'',u),url+extra);
   const value=await readBookingChannelZero(page,stay);
   if(extra==='&lang=ja')expect(value).toEqual(first);else expect(value,extra).toBeNull();
  }
  expect([fulfilled,unexpected]).toEqual([1,0]);
 }finally{await browser.close();}
},12000);
