import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readdir,readFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const root=new URL('../showcase/library/',import.meta.url)
const index=new URL('index.html',root).href
const site='https://sherlock-miller.github.io/webshow/library/'
const data=await readFile(new URL('sites.js',root),'utf8')
const prefix='const webshowSites = '
const entries=JSON.parse(data.slice(prefix.length))

test('网站库只包含静态公开资源，所有记录均有来源、日期、主题和唯一的原站地址',async()=>{
  assert.deepEqual((await readdir(root)).sort(),['credits.txt','index.html','library.css','library.js','sites.js','stream.css','stream.js'])
  assert.ok(data.startsWith(prefix))
  assert.doesNotMatch(data,/[<>]/)
  const page=await readFile(index.startsWith('file:') ? new URL(index) : index,'utf8')
  assert.doesNotMatch(page,/<iframe|<base\b|<script [^>]*src="https?:|<img [^>]*src="https?:|http:\/\//i)
  assert.ok(page.includes('name="referrer" content="no-referrer"'))
  const hosts=new Set(),titles=new Set()
  for(const row of entries) {
    assert.equal(row.length,9)
    const [url,title,topic,lang,src,ref,date,tags,note]=row
    const target=new URL(url)
    assert.equal(target.protocol,'https:')
    assert.equal(target.username+target.password+target.port+target.search+target.hash,'')
    assert.match(target.hostname,/^[a-z0-9.-]+\.[a-z]{2,24}$/)
    assert.doesNotMatch(target.hostname,/\.local$|\.localhost$|\.internal$|\.onion$|^xn--|\.xn--/)
    const host=target.hostname.replace(/^www\./,'')
    assert.ok(!hosts.has(host),host)
    hosts.add(host)
    assert.ok(!titles.has(title.toLowerCase()),title)
    titles.add(title.toLowerCase())
    assert.ok(title.length>=2 && topic && ['中文','英文','其他'].includes(lang))
    assert.ok(['W','R','C','H','A','L','K','T','D'].includes(src))
    if(src==='R') assert.equal(new URL(ref).protocol,'https:')
    if(src==='H'||src==='T') assert.match(ref,/^\d+$/)
    assert.match(date,/^20\d\d-\d\d-\d\d$/)
    assert.ok(Number.isFinite(Date.parse(date)))
    assert.ok(Array.isArray(tags) && tags.every(x=>typeof x==='string') && typeof note==='string')
  }
  assert.equal(hosts.size,entries.length)
})

async function setup(t) {
  const browser=await chromium.launch({channel:process.env.WEBSHOW_BROWSER_CHANNEL||undefined})
  t.after(()=>browser.close())
  const page=await browser.newPage({hasTouch:true})
  page.setDefaultTimeout(7000)
  const alerts=[]
  page.on('pageerror',e=>alerts.push(e.message))
  page.on('console',m=>{if(m.type()==='error') alerts.push(m.text())})
  await page.context().route(/^https?:/,r=>{alerts.push(r.request().url());return r.abort()})
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'share',{value:undefined})
    Object.defineProperty(navigator,'clipboard',{value:undefined})
  })
  t.after(()=>assert.deepEqual(alerts,[]))
  await page.goto(index)
  return page
}

async function swipe(p, dy, dx=0) {
  const {x,y,width,height}=await p.locator('#art').boundingBox()
  const client=await p.context().newCDPSession(p)
  const point=t=>({x:x+width/2+dx*t, y:y+height/2+dy*t})
  await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]})
  for (const t of [.25,.5,.75,1]) await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(t)]})
  await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  await client.detach()
}

test('连续逛 · 触屏手势、键盘、分享、评论、回退与刷新保留当前网址及筛选',async t=>{
  const p=await setup(t)
  const current=()=>p.getAttribute('#open','href')
  await p.setViewportSize({width:390,height:844})
  await p.selectOption('#lang','英文')
  await p.locator('#topics').getByText('互动游戏',{exact:true}).click()
  await p.click('#enterFlow')
  assert.ok(await p.isHidden('#browse'))
  const first=await current()
  await swipe(p,5,85)
  assert.equal(await current(),first)
  await swipe(p,-90)
  await p.waitForFunction(a=>document.querySelector('#open').href!==a,first)
  const second=await current()
  await swipe(p,90)
  await p.waitForFunction(a=>document.querySelector('#open').href===a,first)
  await p.keyboard.press('ArrowDown')
  assert.equal(await current(),second)
  await p.click('#share')
  assert.equal(await p.inputValue('#link'),site+'#site='+new URL(second).hostname.replace(/^www\./,''))
  await p.keyboard.press('Escape')
  await p.click('.gh-comments')
  assert.equal(await p.locator('.gh-thread small').innerText(),second)
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Escape')
  assert.equal(await current(),second)
  assert.ok(await p.isVisible('#flowBar'))
  await p.click('#bookmark')
  await p.click('#like')
  await p.reload()
  assert.equal(await current(),second)
  assert.equal(await p.getAttribute('#like','aria-pressed'),'true')
  assert.equal(await p.getAttribute('#bookmark','aria-pressed'),'true')
  await p.click('#nextSite')
  assert.equal(await p.locator('#meta').innerText(),'互动游戏 · 英文')
  const last=await current()
  await p.keyboard.press('Escape')
  assert.equal(await current(),last)
  assert.equal(await p.inputValue('#lang'),'英文')
  assert.ok(await p.isVisible('#browse'))
  await p.click('#enterFlow')
  await p.goBack()
  await p.locator('#browse').waitFor()
  assert.equal(await current(),last)
})

test('连续逛 · 在筛选范围内一轮不重复，支持屏蔽、撤销、清空和单条收藏',async t=>{
  const p=await setup(t)
  await p.selectOption('#source','W')
  await p.locator('#topics').getByText('互动游戏',{exact:true}).click()
  await p.click('#enterFlow')
  const current=()=>p.getAttribute('#open','href')
  const first=await current()
  await p.click('#like')
  await p.click('#bookmark')
  await p.click('#less')
  const second=await current()
  assert.notEqual(second,first)
  await p.click('#undoLess')
  assert.equal(await current(),first)
  assert.equal(await p.getAttribute('#like','aria-pressed'),'true')
  await p.click('#less')
  assert.equal(await current(),second)
  const rounds=await p.evaluate(()=>{
    const count=items.length-1, urls=[]
    for(let i=0;i<count*3;i++) {urls.push(el('open').href);el('nextSite').click()}
    return {count,urls}
  })
  assert(!rounds.urls.includes(first))
  assert.equal(new Set(rounds.urls.slice(0,rounds.count)).size,rounds.count)
  assert.ok(rounds.urls.every((site,i)=>!i||site!==rounds.urls[i-1]))
  await p.reload()
  await p.click('#tune')
  await p.uncheck('#personalize')
  assert.match(await p.locator('#stats').innerText(),/1 个不感兴趣/)
  await p.click('#resetPrefs')
  await p.click('#exitFlow')
  await p.click('#favorites')
  await p.click('#enterFlow')
  assert.equal(await current(),first)
  assert.ok(await p.isDisabled('#less'))
  assert.ok(await p.isDisabled('#nextSite'))
  await p.click('#bookmark')
  assert.ok(await p.isVisible('#none'))
  assert.ok(await p.isHidden('#flowBar'))
  assert.equal(await current(),null)
})

test('连续逛 · 相同随机序列下喜欢、收藏和打开的主题优先，关闭偏好后恢复探索',async t=>{
  const p=await setup(t)
  const picks=await p.evaluate(()=>{
    const key='webshow-stream-v1'
    const target=items.find(s=>s.topic==='地图旅行' && s.note)
    const start=items.find(s=>s.topic==='生活随笔')
    const choose=(kind,personal=true)=>{
      localStorage.setItem(key,JSON.stringify({personal,liked:kind==='like'?[target.host]:[]}))
      sessionStorage.setItem(key,JSON.stringify({opened:kind==='open'?[target.host]:[]}))
      saved=new Set(kind==='save'?[target.host]:[])
      // Keep the shuffled buckets and topic draw identical in each trial.
      Math.random=()=>0.5
      const deck=createStream()
      deck.enter(start)
      el('nextSite').click()
      const topic=featured.topic
      deck.leave()
      return topic
    }
    return [choose('none'),choose('like'),choose('save'),choose('open'),choose('like',false)]
  })
  assert.deepEqual(picks,['互动游戏','地图旅行','地图旅行','地图旅行','互动游戏'])
})

test('连续逛 · 直接进入、禁用存储、宽窄屏切换和到期撤下',async t=>{
  const p=await setup(t)
  await p.addInitScript(()=>{
    for (const key of ['localStorage','sessionStorage']) Object.defineProperty(window,key,{get(){throw new Error(key)}})
  })
  await p.goto(index+'#flow=1&site=optical.toys')
  await p.reload()
  assert.ok(await p.isVisible('#flowBar'))
  await p.click('#like')
  await p.click('#nextSite')
  await p.click('#backSite')
  assert.equal(await p.getAttribute('#like','aria-pressed'),'true')
  for (const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[1280,800]]) {
    await p.setViewportSize({width,height})
    const overflow=await p.evaluate(()=>{
      const long=[...items].sort((a,b)=>b.title.length-a.title.length).slice(0,10)
      return long.some(s=>{
        show(s)
        return el('spot').scrollWidth>el('spot').clientWidth+1 ||
          document.documentElement.scrollWidth>innerWidth || el('flowNav').getBoundingClientRect().bottom>innerHeight+1
      })
    })
    assert.equal(overflow,false,'width '+width)
  }
  await p.evaluate(()=>{Date.now=()=>Date.parse('2100-01-01'); window.dispatchEvent(new Event('pageshow'))})
  assert.ok(await p.isHidden('#flowBar'))
  assert.ok(await p.isVisible('#none'))
  assert.equal(await p.getAttribute('#open','href'),null)
})

test('网站库支持多词、主题、来源、语言组合和无重复随机，分享只含站点标识',async t=>{
  const p=await setup(t)
  const url=()=>p.getAttribute('#open','href')
  const n=await p.evaluate(()=>all.length)
  assert.equal(n,entries.length,'到期数据应复检或撤下')
  assert.equal(await p.locator('#grid article').count(),24)
  await p.selectOption('#source','W')
  await p.selectOption('#lang','英文')
  await p.locator('#topics').getByText('互动游戏',{exact:true}).click()
  await p.fill('#q','ＯＰＴＩＣＡＬ  toys')
  assert.equal(await url(),'https://optical.toys/')
  assert.equal(await p.locator('#grid article').count(),1)
  assert.ok(await p.isDisabled('#random'))
  await p.click('#bookmark')
  await p.reload()
  assert.equal(await p.getAttribute('#bookmark','aria-pressed'),'true')
  await p.click('#share')
  assert.equal(await p.inputValue('#link'),site+'#site=optical.toys')
  await p.keyboard.press('Escape')
  await p.click('#clear')
  await p.click('#favorites')
  assert.equal(await p.locator('#grid article').count(),1)
  await p.click('.star')
  assert.ok(await p.isVisible('#none'))
  assert.equal(await url(),null)
  await p.click('#clear')
  await p.selectOption('#source','W')
  await p.locator('#topics').getByText('互动游戏',{exact:true}).click()
  const count=await p.evaluate(()=>items.length)
  assert.ok(count>5)
  const visited=new Set([await url()])
  for(let i=1;i<count;i++) {await p.click('#random');visited.add(await url())}
  assert.equal(visited.size,count)
  const last=await url()
  await p.click('#random')
  assert.notEqual(last,await url())
  await p.goto(index+'#site=optical.toys')
  await p.waitForFunction(()=>document.querySelector('#open').href==='https://optical.toys/')
  assert.equal(await p.inputValue('#q'),'')
  assert.equal(await p.inputValue('#source'),'')
  await p.goto(index+'#site=not-in-collection.invalid')
  await p.waitForFunction(()=>document.querySelector('#toast').textContent.includes('不可用'))
})

test('网站库分页和直达链接完整，小屏不溢出，收藏和过期处理遵守原站边界',async t=>{
  const p=await setup(t)
  const href=()=>p.getAttribute('#open','href')
  await p.click('#nextPage')
  assert.equal(await p.inputValue('#page'),'2')
  await p.reload()
  assert.equal(await p.inputValue('#page'),'2')
  await p.fill('#page','999999')
  await p.press('#page','Enter')
  assert.equal(await p.inputValue('#page'),String(Math.ceil(entries.length/24)))
  assert.ok(await p.isDisabled('#nextPage'))
  await p.click('#prevPage')
  const dest=await p.locator('#grid a').first().getAttribute('href')
  await p.locator('.star').first().click()
  await p.locator('.detail').first().click()
  assert.equal(await href(),dest)
  assert.equal(await p.getAttribute('#bookmark','aria-pressed'),'true')
  await p.reload()
  assert.equal(await href(),dest)
  for(const width of [320,390,540,760,768,1024,1440]) {
    await p.setViewportSize({width,height:860})
    const over=await p.evaluate(()=>{
      const examples=[...all].sort((a,b)=>b.title.length-a.title.length).slice(0,24)
      el('grid').replaceChildren(...examples.map(card))
      return examples.some(s=>{show(s);return document.documentElement.scrollWidth>innerWidth})
    })
    assert.equal(over,false,'width '+width)
  }
  const views=await p.evaluate(()=>{
    const result=[]
    for(let i=1;i<=Math.ceil(items.length/size);i++) {
      showPage(i,false)
      for(const a of el('grid').querySelectorAll('a')){
        if(a.rel!=='noopener noreferrer external'||a.target!=='_blank')throw Error(a.href)
        result.push(a.getAttribute('href'))
      }
    }
    return result
  })
  assert.deepEqual(views,entries.map(x=>x[0]))
  await p.evaluate(()=>{
    Date.now=()=>Date.parse('2100-01-01')
    window.dispatchEvent(new Event('pageshow'))
  })
  assert.equal(await href(),null)
  assert.equal(await p.locator('#grid a').count(),0)
  assert.ok(await p.isHidden('#spot'))
  assert.ok(await p.isVisible('#none'))
})
