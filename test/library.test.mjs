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
  assert.deepEqual((await readdir(root)).sort(),['credits.txt','index.html','library.css','library.js','sites.js'])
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
