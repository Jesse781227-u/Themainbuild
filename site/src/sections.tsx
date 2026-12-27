// The opening (finding and buying), asking sellers, the seller side, Smart Reach, Status posts and
// "no website". Buyers come first since 27 Dec 2026: finding and buying is the main product.
// Photos in /public/photos come from Wikimedia Commons (see public/photos/CREDITS.md); the blue and
// mustard dresses are recoloured copies of the cowrie print dress, to show "other colours".
import { AnimatePresence, motion, useInView } from 'framer-motion';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Composer, Header, LinkIcon, ReplyIcon, Ticks, TypingDots } from './components/Chat';
import { Phone, StatusBar } from './components/Phone';
import { PHOTOS } from './demos/scripts';
import { company } from './company';

const ease: [number, number, number, number] = [0.22, 1, 0.36, 1];
const P = (n: string) => `/photos/${n}.jpg`;

// Steps through a scene while it's on screen, then starts again after `hold` ms.
function useScene(times: number[], hold = 4000) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { amount: 0.35 });
  const [step, setStep] = useState(0);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!seen) return;
    setStep(0);
    const ids = times.map((t, k) => window.setTimeout(() => setStep(k + 1), t));
    ids.push(window.setTimeout(() => setRound(r => r + 1), times[times.length - 1] + hold));
    return () => ids.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen, round]);
  return { ref, step };
}


// ── A seller's night: customers writing, and Relay answering every one ──
const NIGHT: { who: string; ask: string; done: string; t: string; fresh?: boolean }[] = [
  { who: 'Bisi', ask: 'how much is the cowrie gown?', done: 'Relay replied. Paid ₦23,500 ✓', t: '23:41' },
  { who: 'Zainab', ask: 'found you on Relay. you deliver to Surulere?', done: 'New buyer. Paid ₦27,000 ✓', t: '23:58', fresh: true },
  { who: 'Kunle', ask: 'una dey open? I need size 42', done: 'Relay replied. Paid ₦18,000 ✓', t: '00:14' },
  { who: 'Tolu', ask: 'abeg is the blue one still available', done: 'Relay replied. Added to cart', t: '01:07' },
  { who: 'Chioma', ask: 'saw your status. I want the top', done: 'From your Status. Paid ₦18,500 ✓', t: '02:13', fresh: true },
];
// Customers' messages arriving at night; Relay answers each one. No phone frame, just the messages.
function Night() {
  const [n, setN] = useState(1);
  useEffect(() => { const id = window.setInterval(() => setN(x => (x >= NIGHT.length + 2 ? 1 : x + 1)), 1700); return () => clearInterval(id); }, []);
  const shown = NIGHT.slice(0, Math.min(n, NIGHT.length)).reverse().slice(0, 4);
  return (
    <div className="feed" aria-label="Customer messages at night, each answered by Relay">
      <AnimatePresence initial={false}>
        {shown.map((x, k) => (
          <motion.div layout key={x.t} className="note" initial={{ opacity: 0, y: -30, scale: 0.94 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.94 }} transition={{ duration: 0.45, ease }}>
            <i className="note-app" />
            <div className="note-body">
              <div className="note-top"><b>{x.who}</b><span>{x.t}</span></div>
              <p>{x.ask}</p>
              <motion.span className={`note-done${x.fresh ? ' fresh' : ''}`} initial={{ opacity: 0, height: 0 }} animate={k === 0 && n <= NIGHT.length ? { opacity: 0, height: 0 } : { opacity: 1, height: 'auto' }} transition={{ duration: 0.35, delay: 0.5 }}>{x.done}</motion.span>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

// ── Smart Reach: cards drop in and stack like falling blocks ──
type Piece = { area: string; name: string; who: string; say: string; tone: string; photo?: string; tilt: number };
const PIECES: Piece[] = [
  { area: 'a', name: 'Back in stock', who: 'For people who asked for it.', say: 'Good news Amaka! The Ankara top is back in your size 🎉', tone: 'lime', photo: PHOTOS.ankaraTop, tilt: -9 },
  { area: 'b', name: 'Left in cart', who: 'For people who stopped at checkout.', say: 'Your slippers are still in your cart. 2 pairs left.', tone: 'paper', photo: PHOTOS.slippers, tilt: 7 },
  { area: 'c', name: 'Price drop', who: 'For people who looked but didn’t buy.', say: 'The linen shirt you liked is now ₦12,000.', tone: 'orange', tilt: -14 },
  { area: 'd', name: 'After delivery', who: 'For yesterday’s buyers.', say: 'Hope you’re enjoying your top! Anything else?', tone: 'ink', tilt: 11 },
  { area: 'e', name: 'Usual order', who: 'For regulars, at the time they usually order.', say: 'It’s about time for your usual jollof. Same again?', tone: 'card', photo: P('jollof-chicken'), tilt: -6 },
  { area: 'f', name: 'Your own campaign', who: 'Tell Relay the offer. It writes the message.', say: '“tell my regulars 10% off this weekend”', tone: 'blue', tilt: 5 },
];
const LAND = ['f', 'd', 'e', 'c', 'b', 'a']; // bottom pieces land first
export function Reach() {
  const ref = useRef<HTMLDivElement>(null);
  const go = useInView(ref, { once: true, amount: 0.2 });
  return (
    <section className="reach" id="reach">
      <div className="wrap">
        <div className="rh-top">
          <h2>Smart Reach brings your buyers <em>back</em>.</h2>
          <p>It remembers what each customer wanted and sends your message to the people most likely to buy. Turn a campaign on once and it keeps running.</p>
        </div>
        <div className="bento-well" ref={ref}>
          <div className="bento">
            {PIECES.map(p => (
              <motion.div key={p.area} className={`blk t-${p.tone}${p.photo ? ' has-photo' : ''}`} style={{ gridArea: p.area }}
                initial={{ y: -1100, rotate: p.tilt }} animate={go ? { y: 0, rotate: 0 } : {}}
                transition={{ type: 'spring', stiffness: 95, damping: 13, mass: 1.1, delay: 0.12 + LAND.indexOf(p.area) * 0.22 }}>
                {p.photo && <img src={p.photo} alt="" />}
                <div className="blk-text">
                  <b>{p.name}</b>
                  <span className="blk-who">{p.who}</span>
                  <span className="blk-say">{p.say}</span>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
        <div className="rh-rules">
          {['One promo a week at most', 'Never at night', 'Customers can stop it any time'].map(r => <span key={r}>{r}</span>)}
        </div>
        <p className="rh-note">Most campaigns cost you nothing. When a message needs paying for, you see Meta’s price first and Relay adds nothing to it. Type <b>REACH</b> to turn campaigns on or off.</p>
      </div>
    </section>
  );
}

// ── Status posts: what the owner posts, and what a mentioned customer sees ──
function StatusCard() {
  return (
    <div className="sc">
      <div className="sc-photo"><img src={PHOTOS.ankaraTop} alt="" /><span className="sc-badge">Back in stock</span></div>
      <b>Ankara Off Shoulder Top</b>
      <span>₦18,500 · sizes 8 to 16</span>
      <div className="sc-shop"><img src={PHOTOS.tee} alt="" />Tee’s Closet</div>
    </div>
  );
}
const Eye = () => <svg width="18" height="18" viewBox="0 0 24 24"><path fill="#fff" d="M12 5C6.5 5 2.7 9.3 1.5 12c1.2 2.7 5 7 10.5 7s9.3-4.3 10.5-7C21.3 9.3 17.5 5 12 5zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z" /></svg>;
const AndroidBack = ({ c }: { c: string }) => <svg width="24" height="24" viewBox="0 0 24 24"><path fill={c} d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z" /></svg>;
function OwnerStatus() {
  return (
    <div className="sv">
      <StatusBar device="android" time="10:42" dark />
      <div className="sv-bars"><i className="full" /><i className="run"><b /></i><i /></div>
      <div className="sv-top"><AndroidBack c="#fff" /><img src={PHOTOS.tee} alt="" /><div><b>My status</b><span>Just now</span></div><span className="sv-dots">⋮</span></div>
      <div className="sv-stage"><StatusCard /></div>
      <p className="sv-cap">Your size is back 😍 Reply to order</p>
      <div className="sv-ment"><span className="at">@</span><span>Mentioned <b>Amaka, Ifeoma</b> and <b>Zainab</b></span></div>
      <div className="sv-foot"><span className="up"><svg width="14" height="8" viewBox="0 0 14 8"><path d="M1 7l6-6 6 6" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" /></svg></span><Eye /> 64</div>
    </div>
  );
}

// A message row in the real WhatsApp styling (components/Chat.tsx classes).
function Row({ side, gap, children, time, read = true }: { side: 'in' | 'out'; gap?: boolean; children: ReactNode; time: string; read?: boolean }) {
  return (
    <motion.div className={`row ${side}${gap ? ' gap' : ''}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }}>
      <div className={`bubble ${side} tail`}><span className="txt">{children}</span><span className="meta">{time}{side === 'out' && <Ticks read={read} />}</span></div>
    </motion.div>
  );
}
function Buttons({ items, icon = 'reply' }: { items: string[]; icon?: 'reply' | 'link' }) {
  return (
    <motion.div className="row in" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}>
      <div className="group wa-btns">{items.map(b => <div key={b} className="wa-btn">{icon === 'link' ? <LinkIcon /> : <ReplyIcon />}{b}</div>)}</div>
    </motion.div>
  );
}
const Typing = () => <motion.div className="row in gap" initial={{ opacity: 0 }} animate={{ opacity: 1 }}><TypingDots /></motion.div>;

function CustomerChat() {
  const { ref, step } = useScene([600, 2400, 3400, 4600, 6200]);
  return (
    <div className="wa wa-iphone" ref={ref}>
      <StatusBar device="iphone" time="10:43" />
      <Header s={{ device: 'iphone', title: 'Tee’s Closet', subtitle: 'Business account', avatar: <img src={PHOTOS.tee} alt="" /> }} typing={step === 3} />
      <div className="body">
        <div className="wallpaper" />
        <div className="stack">
          <div className="chip">Today</div>
          {step >= 1 && (
            <motion.div className="row in gap" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }}>
              <div className="group">
                <div className="bubble in tail media">
                  <div className="quote"><div><b>Tee’s Closet · Status</b><span><span className="at sm">@</span> You were mentioned</span></div><div className="quote-th"><StatusCard /></div></div>
                  <span className="txt">Your size is back 😍 Reply to order</span>
                  <span className="meta">10:42</span>
                </div>
                <div className="wa-btn">View status</div>
              </div>
            </motion.div>
          )}
          {step >= 2 && <Row side="out" gap time="10:43">I want it in size 12 😍</Row>}
          {step === 3 && <Typing />}
          {step >= 4 && <Row side="in" gap time="10:43">Size 12 is available 👌 It’s ₦18,500. Should I add it to your cart?</Row>}
          {step >= 4 && <Buttons items={['Add size 12', 'See more tops']} />}
          {step >= 5 && <Row side="out" gap time="10:44">Add size 12</Row>}
        </div>
      </div>
      <Composer device="iphone" />
      <AnimatePresence>
        {step === 1 && (
          <motion.div className="cc-banner" initial={{ y: -110 }} animate={{ y: 0 }} exit={{ y: -110 }} transition={{ duration: 0.45, ease }}>
            <i className="note-app" /><div><b>Tee’s Closet</b><p>Mentioned you in their status</p></div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
export function Status() {
  return (
    <section className="status" id="status">
      <div className="wrap st-in">
        <div className="st-copy">
          <h2>Post a Status the right people <em>see</em>.</h2>
          <p>Most people scroll past your Status. The customer who asked about that top last week never finds out it’s back.</p>
          <p>Send <b>/status</b> and pick a product. Relay makes the picture and caption, then picks the customers to mention.</p>
          <p>Each one gets your Status straight in their chat with you. When they reply, Relay takes the order.</p>
          <p className="st-small">When you restock or drop a price, Relay offers to make one for you.</p>
        </div>
        <div className="st-phones">
          <div className="st-ph a"><span className="st-lbl">Your Status</span><Phone device="android" maxWidth={270} label="Your WhatsApp Status, with three customers mentioned"><OwnerStatus /></Phone></div>
          <div className="st-ph b"><span className="st-lbl">Amaka’s phone</span><Phone device="iphone" maxWidth={270} label="Amaka is told she was mentioned, replies and pays"><CustomerChat /></Phone></div>
        </div>
      </div>
    </section>
  );
}

// ── Shopper search: a photo of a dress, matches from different sellers, then Buy and pay in the same chat ──
const HITS = [
  { img: P('dress-cowrie-red'), tag: 'Same dress', name: 'Cowrie Print Maxi Dress', price: '₦24,000', shop: 'Kemi Fabrics', area: 'Surulere' },
  { img: P('dress-cowrie-blue'), tag: 'Other colour', name: 'Cowrie Print Maxi, blue', price: '₦23,500', shop: 'Tee’s Closet', area: 'Surulere' },
  { img: P('dress-cowrie-mustard'), tag: 'Other colour', name: 'Cowrie Print Maxi, mustard', price: '₦23,500', shop: 'Tee’s Closet', area: 'Surulere' },
  { img: P('dress-pink'), tag: 'Looks like it', name: 'Smocked Ankara Gown', price: '₦19,000', shop: 'Tomi Wears', area: 'Yaba' },
  { img: P('dress-orange-sleeve'), tag: 'Looks like it', name: 'Organza Sleeve Ankara Dress', price: '₦27,000', shop: 'House of Zee', area: 'Ojuelegba' },
];
const PICK = 1;
const ShopFoot = () => <span className="sp-foot">🛍️ Tee’s Closet · send SEARCH to look at other shops</span>;
function ShopperPhone() {
  const { ref, step } = useScene([500, 1700, 3000, 3900, 5400, 6500, 7200, 7900, 8800, 10300, 11000, 11800, 13600, 14300], 4500);
  const slide = step >= 5 ? -(PICK * 76) : 0;
  return (
    <div className="sp" ref={ref}>
      <div className="wa wa-android">
        <StatusBar device="android" time="14:05" />
        <Header s={{ device: 'android', title: 'Relay', subtitle: 'Find anything near you', avatar: <img src="/logo.png" alt="" /> }} typing={step === 2 || step === 8 || step === 11 || step === 13} />
        <div className="body">
          <div className="wallpaper" />
          <div className="stack">
            <div className="chip">Today</div>
            {step >= 1 && (
              <motion.div className="row out gap" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }}>
                <div className="bubble out tail media pic"><div className="art"><img src={P('dress-cowrie-red')} alt="" /></div><span className="txt">who sells this in Surulere?</span><span className="meta">14:05<Ticks read /></span></div>
              </motion.div>
            )}
            {step === 2 && <Typing />}
            {step >= 3 && <Row side="in" gap time="14:05">Found 5 near Surulere 👇 The same dress, other colours and some that look like it. Tap <b>Buy</b> to order right here.</Row>}
            {step >= 4 && (
              <motion.div className="row in carousel" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease }}>
                <motion.div className="sp-track" animate={{ x: `${slide}%` }} transition={{ duration: 0.8, ease }}>
                  {HITS.map((h, k) => (
                    <div key={h.img} className={`sp-card${k === PICK && step >= 6 ? ' picked' : ''}`}>
                      <div className="sp-img"><img src={h.img} alt="" /><span className={`sp-tag${h.tag === 'Same dress' ? ' same' : ''}`}>{h.tag}</span></div>
                      <div className="sp-txt"><b>{h.name}</b><span className="sp-price">{h.price}</span><span>{h.shop} · {h.area}</span></div>
                      <span className="sp-btn"><ReplyIcon /> Buy{k === PICK && step >= 6 && <motion.i className="tap" initial={{ scale: 0, opacity: 0.5 }} animate={{ scale: 3, opacity: 0 }} transition={{ duration: 0.7 }} />}</span>
                    </div>
                  ))}
                </motion.div>
              </motion.div>
            )}
            {step >= 7 && <Row side="out" gap time="14:06">Buy</Row>}
            {step === 8 && <Typing />}
            {step >= 9 && <Row side="in" gap time="14:06">Cowrie Print Maxi, blue · ₦23,500. Which size? 👗<ShopFoot /></Row>}
            {step >= 9 && <Buttons items={['Size 10', 'Size 12', 'Size 14']} />}
            {step >= 10 && <Row side="out" gap time="14:06">Size 12</Row>}
            {step === 11 && <Typing />}
            {step >= 12 && <Row side="in" gap time="14:06">Added to your cart 🛒<br />Delivery to Surulere: ₦1,500<br />Total: <b>₦25,000</b><ShopFoot /></Row>}
            {step >= 12 && <Buttons items={['Pay ₦25,000']} icon="link" />}
            {step === 13 && <Typing />}
            {step >= 14 && <Row side="in" gap time="14:07">Paid ✓ ₦25,000. Tee’s Closet has your order 🎉 Your receipt is below, and I’ll tell you when it’s on the way.<ShopFoot /></Row>}
          </div>
        </div>
        <Composer device="android" />
      </div>
    </div>
  );
}
// ── Opening: send a photo, find who sells it, buy it in the chat ──
export function Opening() {
  return (
    <section className="hx" id="top">
      <div className="wrap hb-in">
        <div className="hb-copy">
          <motion.h1 initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease }}>Saw something you like? Relay finds who <em>sells it.</em></motion.h1>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.4, duration: 0.8 }}>
            <p>You message five vendors to ask “how much?” Two reply tomorrow. The rest don’t have it.</p>
            <p>Send Relay a photo on WhatsApp instead. You see who has it near you and the price, then buy it in the same chat.</p>
            <div className="op-cta">
              <a className="btn btn-lime" href={company.shopHref}>Find something</a>
              <a className="link light" href="#sell">I sell on WhatsApp ↓</a>
            </div>
          </motion.div>
        </div>
        <motion.div className="hb-phone" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3, duration: 0.9, ease }}>
          <Phone device="android" maxWidth={300} label="A shopper sends Relay a photo of a dress, taps Buy and pays in the same chat"><ShopperPhone /></Phone>
        </motion.div>
      </div>
    </section>
  );
}

// ── Nobody has it listed: Relay asks the sellers (api/src/services/asks.ts). One scene, two phones ──
function Bubble({ side, img, time, children }: { side: 'in' | 'out'; img: string; time: string; children: ReactNode }) {
  return (
    <motion.div className={`row ${side} gap`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease }}>
      <div className={`bubble ${side} tail media pic`}><div className="art"><img src={img} alt="" /></div><span className="txt">{children}</span><span className="meta">{time}{side === 'out' && <Ticks read />}</span></div>
    </motion.div>
  );
}
function AskPhone({ device, time, subtitle, typing, children }: { device: 'iphone' | 'android'; time: string; subtitle: string; typing: boolean; children: ReactNode }) {
  return (
    <div className="sp">
      <div className={`wa wa-${device}`}>
        <StatusBar device={device} time={time} />
        <Header s={{ device, title: 'Relay', subtitle, avatar: <img src="/logo.png" alt="" /> }} typing={typing} />
        <div className="body"><div className="wallpaper" /><div className="stack"><div className="chip">Today</div>{children}</div></div>
        <Composer device={device} />
      </div>
    </div>
  );
}
export function Asking() {
  const { ref, step } = useScene([500, 1700, 2900, 4100, 5700, 7200, 8600, 9900], 5000);
  return (
    <section className="asking" id="ask">
      <div className="wrap st-in">
        <div className="st-copy">
          <h2>Nobody has it listed? Relay <em>asks the sellers</em>.</h2>
          <p>Most of what Nigerians sell was never put online. It’s in a shop, in a chat or on a Status you missed.</p>
          <p>Relay asks sellers who stock that kind of thing. When one says yes, you get the photo and price with a Buy button.</p>
          <p className="st-small">Sellers see your photo and your area. They don’t see your number until you order.</p>
        </div>
        <div className="st-phones" ref={ref}>
          <div className="st-ph a"><span className="st-lbl">Your phone</span>
            <Phone device="android" maxWidth={270} label="A shopper asks for a gown nobody has listed, and a seller's offer arrives with a Buy button">
              <AskPhone device="android" time="16:20" subtitle="Find anything near you" typing={step === 1}>
                {step >= 1 && <Row side="out" time="16:20">orange ankara gown</Row>}
                {step >= 2 && <Row side="in" gap time="16:20">No shop on Relay has "orange ankara gown" yet 😕 Want me to ask sellers who might?</Row>}
                {step >= 2 && <Buttons items={['Ask sellers']} />}
                {step >= 3 && <Row side="out" gap time="16:20">Ask sellers</Row>}
                {step >= 3 && <Row side="in" gap time="16:20">Asked 6 sellers for <b>orange ankara gown</b> 👍 I’ll message you here when one has it.</Row>}
                {step >= 8 && <Bubble side="in" img={P('dress-orange-sleeve')} time="16:31">House of Zee has it 👇<br /><b>Orange ankara gown</b><br />₦27,000<br />House of Zee · Ojuelegba</Bubble>}
                {step >= 8 && <Buttons items={['Buy']} />}
              </AskPhone>
            </Phone>
          </div>
          <div className="st-ph b"><span className="st-lbl">A seller’s phone</span>
            <Phone device="iphone" maxWidth={270} label="A seller is asked for the gown, says yes and sends a photo with the price">
              <AskPhone device="iphone" time="16:29" subtitle="Your shop assistant" typing={step === 6}>
                {step >= 4 && <Row side="in" gap time="16:20">🛍️ A buyer in Surulere wants <b>orange ankara gown</b>. Do you have it?</Row>}
                {step >= 4 && <Buttons items={['Yes, I have it', 'No']} />}
                {step >= 5 && <Row side="out" gap time="16:28">Yes, I have it</Row>}
                {step >= 5 && <Row side="in" gap time="16:28">Send its photo with the price as the caption, e.g. <b>18000</b>.</Row>}
                {step >= 6 && <Bubble side="out" img={P('dress-orange-sleeve')} time="16:31">27000</Bubble>}
                {step >= 7 && <Row side="in" gap time="16:31">Sent to the buyer 👍 <b>Orange ankara gown</b>, ₦27,000. It’s in your shop too.</Row>}
              </AskPhone>
            </Phone>
          </div>
        </div>
      </div>
    </section>
  );
}

// ── The seller's side starts here ──
export function Sellers() {
  return (
    <section className="hx sell" id="sell">
      <div className="wrap hx-in">
        <h2 className="hx-h1">
          <span className="hx-a">You sell? Meet buyers who <em>want it now.</em></span>
        </h2>
        <div className="hx-side">
          <p>Your Status only reaches people who already have your number. Relay sends you people looking for what you sell.</p>
          <p>Being listed is free. When a buyer wants something you haven’t listed, you get asked. Reply with a photo and a price. Send <b>SEARCH OFF</b> if you’d rather not be listed.</p>
          <p>Then Relay answers the chat, takes the order and collects the payment for you, even at 2am.</p>
          <div className="op-cta">
            <a className="btn btn-lime" href={company.ctaHref}>Open my shop free</a>
            <a className="link light" href="#day">See a day of orders ↓</a>
          </div>
        </div>
        <div className="hx-feed"><Night /></div>
      </div>
    </section>
  );
}

// ── No website needed ──
const SITE_COSTS = ['Domain and hosting, every year', 'A designer to build it', 'Someone to keep it updated', 'Another dashboard to check', 'Customers leaving the chat to find it'];
export function NoSite() {
  const ref = useRef<HTMLDivElement>(null);
  const go = useInView(ref, { once: true, amount: 0.4 });
  return (
    <section className="nosite">
      <div className="wrap ns-in">
        <div className="ns-copy">
          <h2>You don’t need a <em>website</em>.</h2>
          <p>Your customers are already on WhatsApp. Send them to a website and most come back to your DM to ask “how much?” anyway.</p>
          <p>Relay turns your WhatsApp into the shop. There’s nothing new for you to pay for or learn.</p>
        </div>
        <div className="ns-bill" ref={ref}>
          <small>What a website asks of you</small>
          {SITE_COSTS.map((c, k) => (
            <div key={c} className="ns-line"><span>{c}</span><motion.i initial={{ scaleX: 0 }} animate={go ? { scaleX: 1 } : {}} transition={{ duration: 0.45, delay: 0.3 + k * 0.25, ease }} /></div>
          ))}
          <motion.div className="ns-total" initial={{ opacity: 0, y: 10 }} animate={go ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.4 + SITE_COSTS.length * 0.25 }}>
            <span>With Relay</span><b>Just your WhatsApp</b>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
