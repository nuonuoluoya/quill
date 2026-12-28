const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const cache = new Map();
const navigation = [];
global.wx = { getStorageSync: k => cache.get(k), setStorageSync: (k, v) => cache.set(k, structuredClone(v)), removeStorageSync: k => cache.delete(k), getStorageInfoSync: () => ({ keys: [...cache.keys()] }), navigateTo: o => navigation.push(o.url), reLaunch: o => navigation.push(o.url), nextTick: fn => Promise.resolve().then(fn), stopPullDownRefresh() { } };
let definition;
global.Page = p => definition = p;
function page(name) { const file = require.resolve(`../pages/${name}/${name}.js`); delete require.cache[file]; require(file); const p = { ...definition, data: structuredClone(definition.data), setData(d) { Object.assign(this.data, d); } }; return p; }
const { content } = require('../models/content');
const { player, playerState } = require('../models/player');
const { auth } = require('../models/auth');
const { progressStore } = require('../models/progress');
const { selectedBook } = require('../models/context');
const { podcast, singleLessonPodcast, chapter: partBody } = require('./fixtures/podcast.cjs');
const book = { bookId: 'b', buildId: 'build', textRevision: 'r', title: 'Book', chapters: [{ id: 'c', title: 'Chapter', sentenceCount: 3, playableCount: 2 }] };
const chapter = { ...book, chapterId: 'c', chapterAudio: { status: 'unavailable', audioId: null, duration: null, reasons: ['Missing'] }, sentences: [1, 2, 3].map(index => ({ id: 's' + index, index, text: index === 3 ? 'Finding lanterns' : 'A quiet morning', audioId: index === 2 ? null : 'a' + index, duration: index === 2 ? null : 3, alignment: { status: index === 2 ? 'needs_review' : 'verified', reasons: index === 2 ? ['Review'] : [] } })) };
const tick = () => new Promise(r => setImmediate(r));
function mockAudio() {
    const audio = { events: {}, playbackRate: 1, currentTime: 0, plays: 0,
        play() { this.plays++; this.events.Play(); }, pause() { this.events.Pause(); },
        seek(target) { this.target = target; }, stop() {}, destroy() {} };
    for (const name of ['Canplay', 'Play', 'Pause', 'TimeUpdate', 'Seeked', 'Ended', 'Error'])
        audio['on' + name] = fn => audio.events[name] = fn;
    return audio;
}
function seriesWithoutClips() {
    return { ...book, bookId: 'series-fixture', contentType: 'tv', contentScope: 'sample', visibility: 'private',
        seasons: [{ id: 's1', title: '第一季', order: 1 }],
        chapters: [{ id: 's1-c48', seasonId: 's1', episodeNumber: 48, title: 'Practice episode', sentenceCount: 2, playableCount: 0 }] };
}
for (const [makeBook, chapterId, label, playable] of [
    [podcast, 'ep001-dg', '第 1 期 · 对话', 1],
    [podcast, 'ep001-pb', '第 1 期 · 教学', 1],
    [podcast, 'ep066-dg', '第 66 期 · 对话', 0],
    [singleLessonPodcast, 'ep0716-lesson', '第 716 期 · 教学', 1],
    [seriesWithoutClips, 's1-c48', '第一季 · 第 48 集', 0]
]) {
    test('全文播放只签发当前部分并保留禁播句位置 · ' + label, async t => {
        const b = makeBook(), c = partBody(b, chapterId);
        b.chapterAudioAvailableCount = b.contentChapterCount = b.chapters.length;
        for (const entry of b.chapters) entry.chapterAudioStatus = 'available';
        const entry = b.chapters.find(part => part.id === chapterId);
        entry.playableCount = playable;
        if (b.contentType === 'tv') Object.assign(c, { seasonId: entry.seasonId, episodeNumber: entry.episodeNumber });
        c.chapterAudio = { status: 'available', audioId: chapterId + '-full', duration: 500, reasons: [] };
        if (!playable) {
            // A complete part may have only review sentences with no individual grants.
            c.sentences[0] = { ...c.sentences[1], id: chapterId + '-s1', index: 1 };
        }
        const detail = '/books/' + b.bookId, root = detail + '/builds/' + b.buildId;
        const path = root + '/chapters/' + chapterId, requests = [];
        t.mock.method(require('../models/auth'), 'api', async (url, method) => {
            if (url === detail || url === root) return b;
            if (url === path) return c;
            requests.push([method, url]);
            return { ...c.chapterAudio, url: 'https://fixture.invalid/' + chapterId + '.mp3',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 900000).toISOString() };
        });
        const audio = mockAudio();
        t.mock.method(player, 'factory', () => audio);
        const p = page('reader');
        t.after(() => { p.onUnload(); content.clear(); });
        p.onLoad({ bookId: b.bookId, buildId: b.buildId, chapterId, sentenceId: c.sentences[1].id });
        await tick();
        assert.equal(p.data.chapterLabel, label);
        assert.equal(p.data.rows.filter(row => row.available).length, playable);
        assert.equal(playerState.status, 'unavailable');
        assert.deepEqual(requests, []);
        p.fullPlay(); await tick();
        assert.equal(audio.src, 'https://fixture.invalid/' + chapterId + '.mp3');
        audio.events.Canplay(); await tick();
        assert.equal(p.data.chapterStatus, '正在全文播放');
        audio.events.Ended(); await tick();
        assert.equal(playerState.status, 'ended');
        player.sentenceMode(); await tick();
        assert.equal(playerState.index, 1);
        assert.equal(playerState.status, 'unavailable');
        assert.deepEqual(requests, [['POST', path + '/playback']]);
    });
}
test('reader scroll closes without reopening from stale touchend, coalesces scroll events and permits the next gesture',async t=>{
 content.book=async()=>book;content.chapter=async()=>chapter;content.snapshot=async()=>book;
 const p=page('reader');t.after(()=>p.onUnload());p.onLoad({bookId:'b'});await tick();
 p.manualScroll();p.revealFavorite({detail:{id:'s1',open:true}});p.scrollRows();const epoch=p.data.scrollEpoch;
 p.revealFavorite({detail:{id:'s1',open:true}});assert.equal(p.data.openedId,'');for(let i=0;i<30;i++)p.scrollRows();assert.equal(p.data.scrollEpoch,epoch);
 p.manualScroll();p.revealFavorite({detail:{id:'s2',open:true}});assert.equal(p.data.openedId,'s2');
});
test('reader row and actual dock actions close swipes before playback; failures, bounds and disabled controls preserve intent',async t=>{
    const { favorites }=require('../models/favorites'),{favoriteId,reference}=require('../utils/favorites');
    const original={status:favorites.status,set:favorites.set,authorize:player.authorize,update:progressStore.update};let favoritesWrites=0,progressWrites=0,rejectAudio;
    favorites.status=async()=>{for(const s of chapter.sentences){const id=favoriteId(reference(book,chapter,s));favorites.states.set(id,{favoriteId:id,saved:true});}};
    favorites.set=async()=>{favoritesWrites++;};progressStore.update=()=>{progressWrites++;};
    content.book=async()=>book;content.chapter=async()=>chapter;content.snapshot=async()=>book;
    const p=page('reader');p.onLoad({bookId:'b'});p.onShow();await tick();
    t.after(()=>{p.onUnload();favorites.status=original.status;favorites.set=original.set;player.authorize=original.authorize;progressStore.update=original.update;favorites.reset();delete global.Component;});
    player.authorize=()=>{assert.equal(p.data.openedId,'');return new Promise((_,reject)=>{rejectAudio=reject;});};
    const savedBefore=p.data.rows.map(r=>r.saved);p.revealFavorite({detail:{id:'s1',open:true}});p.playRow({detail:{id:'s3',index:3}});
    assert.equal(p.data.openedId,'');assert.equal(playerState.index,2);assert.equal(playerState.status,'loading');
    rejectAudio(Object.assign(Error('test audio unavailable'),{code:'SENTENCE_UNPLAYABLE'}));await tick();assert.equal(p.data.openedId,'');assert.equal(playerState.status,'error');
    let definition;global.Component=value=>definition=value;const file=require.resolve('../components/player-dock/player-dock');delete require.cache[file];require(file);
    const dock={...definition.methods,properties:{chapter,frozen:false}};
    p.revealFavorite({detail:{id:'s3',open:true}});dock.action({currentTarget:{dataset:{action:'previous'}}});assert.equal(p.data.openedId,'');assert.equal(playerState.index,1);
    p.revealFavorite({detail:{id:'s1',open:true}});dock.action({currentTarget:{dataset:{action:'next'}}});assert.equal(p.data.openedId,'');assert.equal(playerState.index,2);
    p.revealFavorite({detail:{id:'s1',open:true}});const writes=progressWrites;dock.action({currentTarget:{dataset:{action:'next'}}});assert.equal(p.data.openedId,'s1');assert.equal(progressWrites,writes);
    dock.properties.frozen=true;dock.action({currentTarget:{dataset:{action:'previous'}}});p.data.frozen=true;p.playRow({detail:{id:'s2',index:2}});assert.equal(p.data.openedId,'s1');assert.equal(playerState.index,2);
    assert.equal(favoritesWrites,0);assert.deepEqual(p.data.rows.map(r=>r.saved),savedBefore);
});
test('chapter status, resume failure and explicit restart preserve the selected sentence without reporting sentence playback', async t => {
    const full = { ...chapter, chapterAudio: { status: 'available', audioId: 'track', duration: 3600, reasons: [] } };
    t.mock.method(content, 'book', async () => book);
    t.mock.method(content, 'chapter', async () => full);
    t.mock.method(content, 'snapshot', async () => book);
    let now = Date.now(), requests = 0, audio, component;
    t.mock.method(player, 'now', () => now);
    t.mock.method(player, 'authorize', async (_, id, mode) => {
        assert.equal(mode, 'chapter');
        assert.equal(id, full.chapterId);
        requests++;
        return { audioId: 'track', duration: 3600, url: 'https://fixture.invalid/audio.mp3',
            issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 5400000).toISOString() };
    });
    t.mock.method(player, 'factory', () => (audio = mockAudio()));
    global.Component = value => { component = value; };
    const file = require.resolve('../components/player-dock/player-dock');
    delete require.cache[file]; require(file);
    const dock = { ...component.methods, properties: { chapter: full, frozen: false } };
    const press = action => dock.action({ currentTarget: { dataset: { action } } });
    const p = page('reader');
    t.after(() => { p.onUnload(); delete global.Component; });
    p.onLoad({ bookId: book.bookId, sentenceId: 's3' }); await tick();
    p.fullPlay(); await tick();
    assert.equal(p.data.chapterStatus, '正在准备全文');
    audio.events.Canplay(); audio.currentTime = 123; audio.events.TimeUpdate(); await tick();
    assert.equal(p.data.chapterStatus, '正在全文播放');
    assert.equal(p.data.rows[2].selected, true);
    assert.ok(p.data.rows.every(row => !row.playing));
    press('toggle'); await tick();
    assert.equal(p.data.chapterStatus, '全文播放已暂停');
    now += 5500000;
    press('toggle'); await tick(); audio.events.Canplay();
    assert.equal(audio.target, 123); assert.equal(audio.plays, 0);
    audio.events.Seeked(); await tick(); // The player failed to reach the requested offset.
    assert.equal(p.data.chapterStatus, '全文播放失败');
    assert.equal(playerState.currentTime, 123);
    press('toggle'); await tick(); audio.events.Canplay();
    assert.equal(audio.target, 123); audio.events.Seeked(); await tick();
    press('restart'); await tick();
    assert.equal(requests, 4); assert.equal(playerState.currentTime, 0);
    audio.events.Canplay(); assert.equal(audio.target, undefined); assert.equal(audio.plays, 1);
    audio.events.Ended(); await tick();
    assert.equal(p.data.chapterStatus, '本章播放完毕'); assert.equal(requests, 4);
    press('sentence'); await tick();
    assert.equal(p.data.chapterStatus, ''); assert.equal(playerState.status, 'selected');
    assert.equal(playerState.index, 2); assert.equal(p.data.rows[2].selected, true);
    assert.equal(requests, 4);
});
test('reader favorites acknowledge writes, failure keeps star, hidden reader cannot write favorite practice progress, return restores source', async t => {
    const { favorites } = require('../models/favorites'), { favoriteId, reference } = require('../utils/favorites');
    const { createFavoritesPage } = require('../pages/favorites/view');
    const originalStatus=favorites.status, originalSet=favorites.set, originalUpdate=progressStore.update;
    const refId=favoriteId(reference(book,chapter,chapter.sentences[0])); let fail=false, writes=[];
    favorites.status=async()=>{ for(const s of chapter.sentences) {const id=favoriteId(reference(book,chapter,s));if(!favorites.states.has(id))favorites.states.set(id,{favoriteId:id,saved:false});} };
    favorites.set=async(b,c,s,saved)=>{if(fail)throw Error('write failed');const result={favoriteId:refId,saved};favorites.states.set(refId,result);favorites.changed();return result;};
    progressStore.update=(b,p)=>writes.push([b.bookId,p.sentenceId]);
    content.book=async()=>book;content.chapter=async()=>chapter;content.snapshot=async()=>book;
    const p=page('reader'); let f;
    t.after(()=>{if(f)f.onUnload();p.onUnload();favorites.status=originalStatus;favorites.set=originalSet;progressStore.update=originalUpdate;favorites.reset();});
    p.onLoad({bookId:'b',sentenceId:'s3'});p.onShow();await tick();
    assert.equal(p.data.rows[0].saved,false);await p.changeFavorite({detail:{id:'s1'}});assert.equal(p.data.rows[0].saved,true);
    fail=true;await p.changeFavorite({detail:{id:'s1'}});assert.equal(p.data.rows[0].saved,true);assert.match(p.data.favoriteError,/write failed/);
    const source={...book,bookId:'favorite-source'},item={id:'f',bookId:source.bookId,textRevision:'r',chapterId:'c',sentenceId:'s1',available:true,locatable:true};
    const target={book:source,chapter:{...chapter,bookId:source.bookId},sentence:chapter.sentences[0]};
    const definition=createFavoritesPage({list:async()=>({items:[item],nextCursor:null,total:1,playableCount:1}),resolve:async()=>target});
    f={...definition,data:structuredClone(definition.data),setData(v){Object.assign(this.data,v);}};
    p.onHide();f.onLoad();f.onShow();await tick();await f.practice.select(item,false);player.select(2,false);await tick();assert.equal(writes.length,0);
    f.onHide();p.onShow();await tick();assert.equal(player.book.bookId,'b');assert.equal(playerState.index,2);assert.equal(player.onEnded,null);
    p.click({currentTarget:{dataset:{index:1}}});assert.ok(writes.length>0);assert.ok(writes.every(([bookId,sentenceId])=>bookId==='b'&&sentenceId==='s1'));
    const owned=player.onSelection;f.onUnload();assert.equal(player.onSelection,owned);f=null;
});
test('跟读面板保持打开，关闭后恢复循环偏好且不自动播放', async () => {
    content.book = async () => book; content.chapter = async () => chapter; content.snapshot = async () => book;
    const p = page('reader'); p.onLoad({ bookId: 'b', chapterId: 'c' }); p.onShow(); await tick();
    player.setLoop(true); const { shadowing, shadowState } = require('../models/shadowing');
    p.openShadowing(); await tick(); assert.equal(shadowState.open, true); assert.equal(player.suspended, true); assert.equal(playerState.loop, false);
    shadowing.close(); await tick(); assert.equal(player.suspended, false); assert.equal(playerState.loop, true); assert.notEqual(playerState.status, 'playing'); p.onUnload();
});
after(() => { player.dispose(); for (const r of [progressStore.get(book)])
    r.stop(); });
test('书架：会员分页去重且刷新失败保留书目', async () => { auth.session = { user: { id: 'test-member' } }; content.list = async () => ({ items: [{ ...book, chapterAudioAvailableCount: 0, contentChapterCount: 1 }], nextCursor: 'next' }); const p = page('library'); p.onLoad(); await tick(); assert.equal(p.data.books.length, 1); await p.load(false); assert.equal(p.data.books.length, 1); content.list = async () => { throw Error('请求失败'); }; await p.load(true); assert.equal(p.data.books.length, 1); assert.equal(p.data.error, '请求失败'); p.onUnload(); auth.session = null; });
test('目录：内容加载与继续阅读传递精确章节位置', async () => { content.book = async () => book; const p = page('book'); p.onLoad({ bookId: 'b' }); await tick(); assert.equal(p.data.chapters[0].number, '01'); p.continueReading(); assert.match(navigation.at(-1), /\/pages\/reader\/reader\?bookId=b&buildId=build&chapterId=c/); p.onUnload(); });
test('阅读：不自动播放，搜索保留索引，倍速/切章/后台生命周期', async () => { content.book = async () => book; content.chapter = async () => chapter; content.snapshot = async () => book; const p = page('reader'); p.onLoad({ bookId: 'b', chapterId: 'c' }); p.onShow(); await tick(); assert.equal(p.data.rows.length, 3); assert.equal(playerState.status, 'selected'); p.search({ detail: { value: 'LANTERN' } }); assert.equal(p.data.rows[0].index, 3); assert.equal(p.data.hiddenCurrent, true); p.locate(); await tick(); assert.equal(p.data.rows.length, 3); assert.equal(p.data.target, 'sentence-0'); p.click({ currentTarget: { dataset: { index: 2 } } }); assert.equal(playerState.index, 1); assert.equal(playerState.status, 'unavailable'); assert.equal(progressStore.get(book).state.progress.sentenceId, 's2'); p.onHide(); assert.equal(playerState.loop, false); p.onUnload(); });
test('阅读：页面卸载后迟到内容不会更新页面或启动播放器', async () => { let resolve; content.book = () => new Promise(r => resolve = r); content.chapter = async () => chapter; const p = page('reader'); p.onLoad({ bookId: 'b' }); p.onUnload(); resolve(book); await tick(); assert.equal(p.data.chapter, null); assert.equal(playerState.status, 'selected'); });
test('设置：同意隐私默认未勾选，未同意不请求登录，游客修改倍速独立存储', async () => { const p = page('settings'); selectedBook.value = null; p.onLoad(); p.onShow(); assert.equal(p.data.consent, false); await p.signIn(); assert.equal(auth.session, null); p.setSpeed({ currentTarget: { dataset: { value: 1.25 } } }); assert.equal(p.data.speed, 1.25); assert.equal(cache.get(`pidan:${require('../utils/http').environment}:guest:speed`), 1.25); p.onUnload(); });
test('公开内容目录和固定版本正文可供游客阅读，但不会自动登录或播放', async () => {
    const sample = { ...book, visibility: 'sample-public', contentScope: 'sample' };
    content.book = async () => sample;
    const authModule = require('../models/auth'), originalApi = authModule.api;
    authModule.api = async () => sample;
    let chapterRequests = 0;
    content.chapter = async () => { chapterRequests++; return chapter; };
    try {
        for (const [name, query] of [['book', { bookId: 'b' }], ['reader', { bookId: 'b' }], ['reader', { bookId: 'b', buildId: 'build' }]]) {
            const p = page(name); p.onLoad(query); await tick();
            assert.equal(p.data.error, '');
            assert.equal(p.data.book.bookId, sample.bookId);
            if (name === 'reader') assert.equal(p.data.rows.length, 3);
            assert.equal(auth.session, null);
            assert.notEqual(playerState.status, 'playing');
            p.onUnload();
        }
        assert.equal(chapterRequests, 2);
    } finally { authModule.api = originalApi; }
});
