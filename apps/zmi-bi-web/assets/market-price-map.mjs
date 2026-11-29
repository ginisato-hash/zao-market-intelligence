const DAY = 86_400_000;
const SOURCES = ['Booking', 'じゃらん', '楽天'];
const number = new Intl.NumberFormat('ja-JP');
const observedTime = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium',
});
const yen = value => number.format(value) + '円';
const iso = day => new Date(day * DAY).toISOString().slice(0, 10);
const parseDay = text => /^\d{4}-\d{2}-\d{2}$/u.test(text) ? Date.parse(text + 'T00:00:00Z') / DAY : NaN;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const rangeKey = 'zmi-market-map-range';

export function forwardRange(now) {
    const today = Math.floor((now + 9 * 3_600_000) / DAY);
    return [today, today + 89];
}

export function calendarDay(day) {
    const date = new Date(day * DAY);
    const weekday = date.getUTCDay();
    return { weekend: weekday === 0 || weekday === 6, weekStart: weekday === 1, monthStart: date.getUTCDate() === 1 };
}

function recency(time, first, last) {
    if (first === last) return 1;
    return clamp((time - first) / (last - first), 0, 1);
}

export function facilityHue(name) {
    let hash = 2166136261;
    for (const character of name.normalize('NFKC')) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
    return (hash >>> 0) % 360;
}

export function observationLightness(time, first, last) {
    return 78 - 44 * recency(time, first, last);
}

const color = (hue, lightness) => `hsl(${hue} 68% ${lightness}%)`;
const passes = (p, source, facility) => (source < 0 || p[4] === source) && (facility < 0 || p[3] === facility);

export function exactCoordinate(index, day, price, source, facility = -1) {
    return (index.get(day) ?? []).filter(p => p[1] === price && passes(p, source, facility));
}

export function verifyObservations(document) {
    const { manifest, observed, properties, conditions } = document;
    if (document.schema !== 'ZMI_MARKET_PRICE_OBSERVATIONS_V1' || document.currency !== 'JPY' ||
        !Array.isArray(observed) || observed.length !== manifest.points || !observed.length ||
        !Array.isArray(properties) || manifest.facilities !== properties.length || !Array.isArray(conditions) ||
        observed[0][2] !== manifest.firstObservedAt || observed.at(-1)[2] !== manifest.lastObservedAt) {
        throw Error('観測データの件数を照合できません');
    }
    let previous = -Infinity;
    const index = new Map();
    for (const p of observed) {
        if (p.length !== 6 || !p.every(Number.isSafeInteger) || p[0] < manifest.firstStayDay ||
            p[0] > manifest.lastStayDay || p[1] <= 0 || p[2] < previous ||
            !properties[p[3]] || !SOURCES[p[4]] || !conditions[p[5]]) throw Error('観測レコードを照合できません');
        previous = p[2];
        const list = index.get(p[0]) ?? [];
        list.push(p);
        index.set(p[0], list);
    }
    return index;
}

function mount() {
    const $ = id => document.getElementById('marketMap' + id);
    const canvas = $('Canvas'), summary = $('Summary'), rangeFrom = $('From'), rangeTo = $('To'), filter = $('Source');
    const facilityFilter = $('Facility');
    const dayInput = $('InspectDay'), tooltip = $('Tooltip'), detail = $('Details'), detailRecords = $('DetailRecords');
    const ctx = canvas.getContext('2d');
    const perPage = 30;
    let model, index, hues, colorCache, from, to, selected = null, page = 0, plot, pending = false, drag = null;
    let rangeMode = 'forward';
    try {
        const saved = JSON.parse(sessionStorage.getItem(rangeKey));
        if (saved?.mode === 'all') rangeMode = 'all';
        if (saved?.mode === 'manual' && Number.isSafeInteger(saved.from) && Number.isSafeInteger(saved.to) && saved.from <= saved.to) {
            rangeMode = 'manual';
            ({ from, to } = saved);
        }
    } catch { /* Storage may be disabled. Use the current JST window. */ }
    const source = () => filter.value === 'all' ? -1 : Number(filter.value);
    const facility = () => facilityFilter.value === 'all' ? -1 : Number(facilityFilter.value);
    const bounds = () => {
        const [today, limit] = forwardRange(Date.now());
        return [Math.min(today, model.manifest.firstStayDay), Math.max(limit, model.manifest.lastStayDay)];
    };

    function schedule() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; if (model && ctx) render(); });
    }

    function setRange(start, end, mode = 'manual') {
        if (!model || !Number.isFinite(start) || !Number.isFinite(end) || start > end) return;
        const [first, last] = bounds();
        rangeMode = mode;
        from = clamp(Math.round(start), first, last);
        to = clamp(Math.round(end), from, last);
        for (const control of [rangeFrom, rangeTo, dayInput]) {
            control.min = iso(first);
            control.max = iso(last);
        }
        rangeFrom.value = iso(from);
        rangeTo.value = iso(to);
        try { sessionStorage.setItem(rangeKey, JSON.stringify({ mode, from, to })); } catch { /* Optional storage. */ }
        dayInput.value = iso(clamp(parseDay(dayInput.value) || from, from, to));
        if (selected && (selected.day < from || selected.day > to)) showDetails(null);
        tooltip.hidden = true;
        schedule();
    }

    function shift(days) {
        if (!model) return;
        const [first, last] = bounds();
        const start = clamp(from + days, first, last - (to - from));
        setRange(start, start + to - from);
    }

    function zoom(scale, anchor = (from + to) / 2) {
        if (!model) return;
        const [first, last] = bounds();
        const width = Math.min(last - first, Math.max(0, Math.round((to - from + 1) * scale) - 1));
        const fraction = from === to ? 0.5 : (anchor - from) / (to - from);
        const start = clamp(Math.round(anchor - width * fraction), first, last - width);
        setRange(start, start + width);
    }

    function render() {
        const size = canvas.getBoundingClientRect();
        if (size.width <= 0 || size.height <= 0) return;
        const scale = Math.min(2, window.devicePixelRatio || 1);
        const width = Math.round(size.width), height = Math.round(size.height);
        if (canvas.width !== width * scale || canvas.height !== height * scale) {
            canvas.width = width * scale;
            canvas.height = height * scale;
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, width, height);
        const left = width < 500 ? 60 : 78, right = width - 17, top = 52, bottom = height - 50;
        const src = source(), fac = facility(), properties = new Set();
        let count = 0, max = 0;
        for (const p of model.observed) {
            if (p[0] < from || p[0] > to || !passes(p, src, fac)) continue;
            count++;
            max = Math.max(max, p[1]);
            properties.add(p[3]);
        }
        const unit = 10 ** Math.floor(Math.log10(Math.max(max / 5, 1)));
        const rawStep = Math.max(max / 5, 1) / unit;
        const step = (rawStep <= 1 ? 1 : rawStep <= 2 ? 2 : rawStep <= 5 ? 5 : 10) * unit;
        const upper = Math.max(step, Math.ceil(max / step) * step);
        const x = day => from === to ? (left + right) / 2 : left + (day - from) / (to - from) * (right - left);
        const y = price => bottom - price / upper * (bottom - top);
        plot = { left, right, top, bottom, upper, x, y };

        const span = to - from;
        const showWeeks = span <= 120;
        const halfDay = span ? (right - left) / span / 2 : (right - left) / 2;
        ctx.fillStyle = '#eef3f5';
        for (let day = from; day <= to; day++) {
            if (!calendarDay(day).weekend) continue;
            const start = Math.max(left, x(day) - halfDay);
            ctx.fillRect(start, top, Math.min(right, x(day) + halfDay) - start, bottom - top);
        }

        ctx.font = '11px system-ui, sans-serif';
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#d8e6e5';
        ctx.fillStyle = '#416164';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let tick = 0; tick <= upper; tick += step) {
            const yy = y(tick);
            ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
            ctx.fillText(number.format(tick), left - 7, yy);
        }
        ctx.textAlign = 'left';
        ctx.fillText('取得料金（円）', 12, 24);
        ctx.textBaseline = 'top';
        const startDate = new Date(from * DAY);
        const nextMonth = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, 1) / DAY;
        let lastWeekLabel = -Infinity, lastMonthLabel = -Infinity;
        for (let day = from; day <= to; day++) {
            const { weekStart, monthStart } = calendarDay(day);
            const xx = x(day);
            if (monthStart || (showWeeks && weekStart)) {
                ctx.strokeStyle = monthStart ? '#8fa9ad' : '#d8e6e5';
                ctx.beginPath(); ctx.moveTo(xx, top); ctx.lineTo(xx, bottom + 4); ctx.stroke();
            }
            const leadingMonth = day === from && (nextMonth > to || x(nextMonth) - xx >= 65);
            if ((monthStart || leadingMonth) && xx - lastMonthLabel >= 65) {
                const label = iso(day).slice(0, 7);
                ctx.textAlign = 'left';
                ctx.fillText(label.replace('-', '年') + '月', Math.min(xx + 3, right - 65), top - 16);
                lastMonthLabel = xx;
            }
            if (showWeeks && (weekStart || day === from) && xx - lastWeekLabel >= 46) {
                ctx.textAlign = 'center';
                ctx.fillText(iso(day).slice(5).replace('-', '/'), xx, bottom + 8);
                lastWeekLabel = xx;
            }
        }
        ctx.textAlign = 'center';
        ctx.fillText('宿泊日 ' + iso(from) + (from === to ? '' : ' 〜 ' + iso(to)), (left + right) / 2, bottom + 29);
        if (!count) ctx.fillText('この範囲に料金観測はありません', (left + right) / 2, (top + bottom) / 2);

        ctx.save();
        ctx.beginPath(); ctx.rect(left - 2, top - 2, right - left + 4, bottom - top + 4); ctx.clip();
        const radius = span > 200 ? 1.2 : span > 45 ? 1.6 : 2.25;
        let lastColor = '', lastOpacity = -1;
        for (const p of model.observed) {
            if (p[0] < from || p[0] > to || !passes(p, src, fac)) continue;
            const lightness = observationLightness(p[2], model.manifest.firstObservedAt, model.manifest.lastObservedAt);
            const shade = Math.round(lightness);
            const pointColor = colorCache[p[3]][shade];
            const opacity = 0.35 + 0.55 * (78 - shade) / 44;
            if (pointColor !== lastColor) { ctx.fillStyle = pointColor; lastColor = pointColor; }
            if (opacity !== lastOpacity) { ctx.globalAlpha = opacity; lastOpacity = opacity; }
            ctx.fillRect(x(p[0]) - radius, y(p[1]) - radius, radius * 2, radius * 2);
        }
        ctx.restore();
        if (selected?.price != null && selected.day >= from && selected.day <= to && selected.price <= upper) {
            ctx.strokeStyle = '#102f33';
            ctx.beginPath(); ctx.arc(x(selected.day), y(selected.price), 6, 0, Math.PI * 2); ctx.stroke();
        }
        const label = `${number.format(count)}点・${number.format(properties.size)}施設  ｜  最終観測 ${observedTime.format(model.manifest.lastObservedAt)} JST`;
        if (summary.textContent !== label) summary.textContent = label;
    }

    function location(event) {
        const rect = canvas.getBoundingClientRect();
        return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    function nearest(loc) {
        if (!plot || loc.x < plot.left - 8 || loc.x > plot.right + 8 || loc.y < plot.top - 8 || loc.y > plot.bottom + 8) return null;
        const fraction = (loc.x - plot.left) / (plot.right - plot.left), day = from + (to - from) * fraction;
        const radiusDays = Math.ceil((to - from) * 8 / (plot.right - plot.left));
        const first = clamp(Math.floor(day) - radiusDays, from, to);
        const last = clamp(Math.ceil(day) + radiusDays, from, to);
        const src = source(), fac = facility();
        let best = null, distance = 65;
        for (let d = first; d <= last; d += 1) {
            const dx = plot.x(d) - loc.x;
            if (Math.abs(dx) > 8) continue;
            for (const p of index.get(d) ?? []) {
                if (!passes(p, src, fac)) continue;
                const dy = plot.y(p[1]) - loc.y, squared = dx * dx + dy * dy;
                if (squared < distance || (squared === distance && p[2] > (best?.[2] ?? 0))) {
                    best = p; distance = squared;
                }
            }
        }
        return best;
    }

    const element = (tag, text) => {
        const el = document.createElement(tag);
        el.textContent = text;
        return el;
    };
    const meals = { meal_included: '食事付き', confirmed_room_only: '素泊まり', assumed_room_only: '素泊まり想定' };
    const taxes = { included: '税込表示', excluded: '税別表示', unknown: '税条件不明' };
    const bases = { observed_product: '商品観測額', normalized: '正規化額', per_person: '1人当たり', listed: '掲載額' };
    const qualities = { high: '信頼度 高', medium: '信頼度 中', low_or_unknown: '信頼度 低・不明' };
    const roomBases = { confirmed_two_person_standard_room: '2名標準室', probable_two_person_standard_room: '2名標準室の可能性' };

    function showDetails(selection, nextPage = 0) {
        selected = selection;
        page = nextPage;
        detail.hidden = !selection;
        if (!selection) return;
        dayInput.value = iso(selection.day);
        const src = source(), fac = facility();
        const lines = selection.price == null
            ? (index.get(selection.day) ?? []).filter(p => passes(p, src, fac))
            : exactCoordinate(index, selection.day, selection.price, src, fac);
        const start = page * perPage;
        const visible = lines.slice(Math.max(0, lines.length - start - perPage), Math.max(0, lines.length - start)).reverse();
        $('DetailTitle').textContent = `${iso(selection.day)}${selection.price == null ? '' : '・' + yen(selection.price)} ｜ ${number.format(lines.length)}件${lines.length > perPage ? '（' + (start + 1) + '〜' + (start + visible.length) + '件）' : ''}`;
        const fragment = document.createDocumentFragment();
        for (const p of visible) {
            const c = model.conditions[p[5]], row = document.createElement('div');
            row.className = 'market-map-detail-row';
            const at = element('time', observedTime.format(p[2]) + ' JST');
            at.dateTime = new Date(p[2]).toISOString();
            row.append(element('strong', model.properties[p[3]]), element('span', SOURCES[p[4]] + '・' + yen(p[1])), at,
                element('small', [
                    c.adults == null ? '人数不明' : '大人' + c.adults + '名',
                    c.children == null ? null : '子ども' + c.children + '名',
                    c.rooms == null ? null : c.rooms + '室', c.nights == null ? null : c.nights + '泊',
                    meals[c.meal] ?? '食事不明', roomBases[c.roomBasis] ?? '客室条件は参考',
                    taxes[c.tax], bases[c.basis], qualities[c.quality], c.referenceOnly ? '価格策定の参考表示' : null,
                ].filter(Boolean).join(' ／ ')));
            fragment.append(row);
        }
        detailRecords.replaceChildren(fragment);
        $('DetailNav').hidden = lines.length <= perPage;
        $('DetailPrev').disabled = page === 0;
        $('DetailNext').disabled = start + perPage >= lines.length;
        schedule();
    }

    canvas.addEventListener('pointerdown', event => {
        if (!model || !plot) return;
        drag = { x: event.clientX, y: event.clientY, first: from, span: to - from, moved: false };
    });
    canvas.addEventListener('pointermove', event => {
        if (!model || !plot) return;
        const loc = location(event);
        if (drag && Math.abs(event.clientX - drag.x) > 5 && Math.abs(event.clientX - drag.x) > Math.abs(event.clientY - drag.y)) {
            const movement = Math.round((drag.x - event.clientX) * drag.span / (plot.right - plot.left));
            const [firstDay, lastDay] = bounds();
            const first = clamp(drag.first + movement, firstDay, lastDay - drag.span);
            if (!drag.moved) canvas.setPointerCapture(event.pointerId);
            drag.moved = true;
            setRange(first, first + drag.span);
            return;
        }
        if (event.pointerType === 'touch' || drag?.moved) return;
        const p = nearest(loc);
        tooltip.hidden = !p;
        if (!p) return;
        const count = exactCoordinate(index, p[0], p[1], source(), facility()).length;
        tooltip.textContent = `${iso(p[0])}・${yen(p[1])}・${number.format(count)}件`;
        tooltip.style.left = clamp(loc.x + 10, 8, canvas.clientWidth - Math.min(205, canvas.clientWidth - 16)) + 'px';
        tooltip.style.top = Math.max(4, loc.y - 35) + 'px';
    });
    canvas.addEventListener('pointerup', event => {
        if (!drag?.moved && model) {
            const point = nearest(location(event));
            if (point) showDetails({ day: point[0], price: point[1] });
        }
        drag = null;
    });
    canvas.addEventListener('pointercancel', () => { drag = null; tooltip.hidden = true; });
    canvas.addEventListener('pointerleave', () => { tooltip.hidden = true; if (!drag?.moved) drag = null; });
    canvas.addEventListener('wheel', event => {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey || !model || !plot) return;
        event.preventDefault();
        const anchor = from + (to - from) * clamp((location(event).x - plot.left) / (plot.right - plot.left), 0, 1);
        zoom(event.deltaY > 0 ? 1.25 : 0.8, anchor);
    }, { passive: false });

    $('Prev').onclick = () => shift(-Math.max(1, Math.round((to - from) / 3)));
    $('Next').onclick = () => shift(Math.max(1, Math.round((to - from) / 3)));
    $('ZoomIn').onclick = () => zoom(0.60);
    $('ZoomOut').onclick = () => zoom(1.65);
    canvas.addEventListener('keydown', event => {
        const id = { ArrowLeft: 'Prev', ArrowRight: 'Next', '+': 'ZoomIn', '-': 'ZoomOut', Home: 'All' }[event.key];
        if (id) { event.preventDefault(); $(id).click(); }
    });
    $('All').onclick = () => model && setRange(model.manifest.firstStayDay, model.manifest.lastStayDay, 'all');
    $('Today').onclick = () => model && setRange(...forwardRange(Date.now()), 'forward');
    rangeFrom.onchange = () => setRange(parseDay(rangeFrom.value), Math.max(parseDay(rangeFrom.value), parseDay(rangeTo.value)));
    rangeTo.onchange = () => setRange(Math.min(parseDay(rangeFrom.value), parseDay(rangeTo.value)), parseDay(rangeTo.value));
    filter.onchange = () => { showDetails(selected); schedule(); };
    facilityFilter.onchange = () => { showDetails(selected); schedule(); };
    $('Inspect').onclick = () => {
        const day = parseDay(dayInput.value);
        if (model && Number.isFinite(day)) showDetails({ day, price: null });
    };
    $('DetailPrev').onclick = () => showDetails(selected, page - 1);
    $('DetailNext').onclick = () => showDetails(selected, page + 1);
    new ResizeObserver(schedule).observe(canvas);

    function load() {
        fetch('data/market_price_observations.json', { cache: 'no-cache' })
            .then(response => { if (!response.ok) throw Error('市場価格を読み込めません'); return response.json(); })
            .then(document => {
                index = verifyObservations(document);
                if (!model) SOURCES.forEach((name, i) => filter.append(new Option(name, String(i))));
                const previous = model;
                const activeFacility = previous?.properties[facility()];
                model = document;
                hues = model.properties.map(facilityHue);
                colorCache = hues.map(hue => Array.from({ length: 79 }, (_, shade) => color(hue, shade)));
                const names = model.properties.map((name, i) => ({ name, i })).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
                facilityFilter.replaceChildren(new Option('全施設', 'all'), ...names.map(({ name, i }) => new Option(name, String(i))));
                if (activeFacility && model.properties.includes(activeFacility)) facilityFilter.value = String(model.properties.indexOf(activeFacility));
                $('FacilityKey').replaceChildren(...names.map(({ name, i }) => {
                    const swatch = element('i', '');
                    swatch.style.background = color(hues[i], 43);
                    const label = element('span', name);
                    label.prepend(swatch);
                    return label;
                }));
                showDetails(null);
                if (rangeMode === 'manual') setRange(from, to);
                else $(rangeMode === 'all' ? 'All' : 'Today').click();
            })
            .catch(() => { summary.textContent = model ? '更新できませんでした。直前の観測を表示しています。' : '市場価格マップのデータを読み込めませんでした。'; });
    }
    document.getElementById('refreshBtn').addEventListener('click', load);
    load();
}

if (typeof document !== 'undefined' && document.getElementById('marketMapCanvas')) mount();
