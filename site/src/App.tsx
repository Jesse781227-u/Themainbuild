import { AnimatePresence, motion, useMotionValueEvent, useScroll, useSpring, useTransform } from 'framer-motion';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEVICES, Phone } from './components/Phone';
import { Chat } from './components/Chat';
import { PaymentMatch, Receipt } from './components/Infographics';
import { DAY } from './demos/scripts';
import { company } from './company';
import { Opening, Asking, Sellers, Reach, Status, NoSite } from './sections';

const ease: [number, number, number, number] = [0.22, 1, 0.36, 1];

function useLagosTime() {
  const fmt = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const [t, setT] = useState(fmt);
  useEffect(() => { const id = window.setInterval(() => setT(fmt()), 20_000); return () => clearInterval(id); }, []);
  return t;
}

function useViewport() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight });
  const [v, setV] = useState(read);
  useEffect(() => { const on = () => setV(read()); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  return v;
}

const Logo = ({ size = 32 }: { size?: number }) => <img src="/logo.png" width={size} height={size} alt="" className="logo" />;

function Rise({ children, delay = 0, className, as = 'div' }: { children: ReactNode; delay?: number; className?: string; as?: 'div' | 'li' }) {
  const M = as === 'li' ? motion.li : motion.div;
  return <M className={className} initial={{ opacity: 0, y: 26 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, amount: 0.3 }} transition={{ duration: 0.8, delay, ease }}>{children}</M>;
}

function Strip() {
  const t = useLagosTime();
  return (
    <header className="strip">
      <div className="wrap strip-in">
        <a href="#top" className="brand"><Logo /><span>Relay</span></a>
        <div className="open">{t} in Nigeria</div>
        <nav className="strip-nav"><a href="#sell">Sell on Relay</a><a className="btn btn-ink sm" href={company.shopHref}>Find something</a></nav>
      </div>
    </header>
  );
}

// Phones: a call to action that stays in reach after the opening, and steps aside for the closing one.
function MobileCta() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const on = () => {
      const y = window.scrollY, vh = window.innerHeight;
      const close = document.querySelector('.close') as HTMLElement | null;
      const day = document.querySelector('.day') as HTMLElement | null;
      const end = close ? close.offsetTop - vh + 120 : Infinity;
      const sell = document.querySelector('.sell') as HTMLElement | null;
      const inDay = !!day && y > day.offsetTop - vh * 0.5 && y < day.offsetTop + day.offsetHeight - vh * 0.6;
      setShow(!!sell && y > sell.offsetTop + sell.offsetHeight - vh * 0.5 && y < end && !inDay);
    };
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return (
    <AnimatePresence>
      {show && (
        <motion.div className="m-cta" initial={{ y: 90 }} animate={{ y: 0 }} exit={{ y: 90 }} transition={{ duration: 0.3, ease }}>
          <span><b>Pay only when you sell</b></span>
          <a className="btn btn-lime" href={company.ctaHref}>Open my shop</a>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── The day: one pinned phone, the clock and the sky move as you scroll ──
const isDark = (hex: string) => { const n = parseInt(hex.slice(1), 16); const r = n >> 16, g = (n >> 8) & 255, b = n & 255; return 0.299 * r + 0.587 * g + 0.114 * b < 150; };

function Day() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end end'] });
  const [i, setI] = useState(0);
  useMotionValueEvent(scrollYProgress, 'change', v => setI(Math.min(DAY.length - 1, Math.max(0, Math.floor(v * DAY.length * 0.999)))));
  const stops = DAY.map((_, k) => k / (DAY.length - 1));
  const sky = useTransform(scrollYProgress, stops, DAY.map(s => s.sky));
  const sunX = useTransform(scrollYProgress, [0, 1], ['46%', '96%']);
  const sunY = useTransform(scrollYProgress, [0, 0.5, 1], ['30%', '9%', '30%']);
  const bar = useSpring(scrollYProgress, { stiffness: 140, damping: 30 });
  const s = DAY[i];
  const dark = isDark(s.sky);
  const { w, h } = useViewport();
  const mobile = w < 900;
  const d = DEVICES[s.script.device];
  const ratio = (d.w + d.bezel * 2) / (d.h + d.bezel * 2);
  const phoneW = Math.round(Math.min(mobile ? 290 : 330, (h - (mobile ? 300 : 110)) * ratio, w - 40));
  const jump = (k: number) => { const el = ref.current; if (!el) return; const top = el.offsetTop + (el.offsetHeight - h) * ((k + 0.5) / DAY.length); window.scrollTo({ top, behavior: 'smooth' }); };
  return (
    <section className="day" id="day" ref={ref} style={{ height: `${DAY.length * (mobile ? 100 : 110)}vh` }}>
      <motion.div className={`day-pin${dark ? ' night' : ''}`} style={{ backgroundColor: sky }}>
        <motion.div className="sun" style={{ left: sunX, top: sunY }} aria-hidden><i className={dark ? 'moon' : ''} /></motion.div>
        <div className="wrap day-in">
          <div className="day-copy">
            <div className="day-head">
              <div className="clock" aria-live="polite">
                <AnimatePresence mode="popLayout">
                  <motion.span key={s.time} initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -40, opacity: 0 }} transition={{ duration: 0.45, ease }}>{s.time}</motion.span>
                </AnimatePresence>
              </div>
              <span className="day-tag">{s.tag}</span>
            </div>
            <AnimatePresence mode="wait">
              <motion.div key={i} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.4, ease }}>
                <h2>{s.title}</h2>
                <p>{mobile ? s.short : s.body}</p>
              </motion.div>
            </AnimatePresence>
            <div className="hours">
              <motion.i className="hours-bar" style={{ scaleX: bar }} />
              {DAY.map((x, k) => <button key={x.time} className={k === i ? 'on' : k < i ? 'past' : ''} onClick={() => jump(k)} aria-label={`${x.time}: ${x.tag}`}><span>{x.time}</span></button>)}
            </div>
          </div>
          <div className="day-phone" style={{ width: phoneW }}>
            <AnimatePresence mode="wait">
              <motion.div key={i} initial={{ opacity: 0, y: 40, rotate: -2 }} animate={{ opacity: 1, y: 0, rotate: 0 }} exit={{ opacity: 0, y: -30, rotate: 2 }} transition={{ duration: 0.5, ease }}>
                <Phone device={s.script.device} maxWidth={phoneW} label={`${s.who}'s phone at ${s.time}`}><Chat script={s.script} speed={mobile ? 1.6 : 1.25} loop={false} /></Phone>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </motion.div>
    </section>
  );
}

// ── Talk to your shop: things owners type, and what happens ──
const PHRASES: [string, string, string][] = [
  ['jollof is finished', 'Marked sold out. Your customers stop seeing it.', 'Undo for 10 min'],
  ['egusi restock 20', 'Back in stock with 20 plates.', 'Undo for 10 min'],
  ['who hasn’t paid?', 'Every order still waiting for money.', 'Instant'],
  ['RLY-7PL2M is out for delivery', 'Your customer is told straight away.', 'Instant'],
  ['zobo price 1000', 'Waits for your Confirm before it changes.', 'Asks first'],
  ['remind people who left their cart', 'Turns on cart reminders for you.', 'Asks first'],
  ['how far with sales this week?', 'Your week so far, in one message.', 'Instant'],
  ['withdraw 80k', 'Sends it to your bank after one Confirm.', 'Asks first'],
];
function Phrasebook() {
  return (
    <section className="phrase">
      <div className="wrap">
        <Rise className="ph-head">
          <h2>Run your shop by <em>texting</em> it.</h2>
          <p>Type or send a voice note in English or Pidgin. Anything that touches your money waits for your Confirm.</p>
        </Rise>
        <ul className="ph-list">
          {PHRASES.map(([say, does, how], k) => (
            <Rise as="li" key={say} delay={k * 0.05}>
              <span className="ph-say">“{say}”</span>
              <span className="ph-does">{does}</span>
              <span className={`ph-how ${how === 'Asks first' ? 'ask' : ''}`}>{how}</span>
            </Rise>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Payments() {
  return (
    <section className="pay">
      <div className="wrap">
        <Rise className="pay-head">
          <h2>Only real money marks your order paid.</h2>
          <p>Fake transfer alerts cost you stock and rider fees. Relay waits until the exact amount reaches your account.</p>
        </Rise>
        <PaymentMatch />
      </div>
    </section>
  );
}

function Cost() {
  return (
    <section className="cost">
      <div className="wrap cost-in">
        <Rise className="cost-copy">
          <h2>You only pay when you get paid.</h2>
          <p>Your customers already buy from you on WhatsApp. Relay gives you a catalogue, a cart and payments right there in the chat.</p>
          <p>There is nothing to pay upfront or monthly. When an order is paid, 4.5% goes to Relay and the rest is yours.</p>
          <ul className="cost-points">
            <li><b>Start with what you have.</b> Send your menu, price list or services as a photo or a PDF.</li>
            <li><b>Keep your number.</b> Your customers message the number they already know.</li>
            <li><b>Withdraw any time.</b> Your money goes straight to your bank, free.</li>
          </ul>
        </Rise>
        <Receipt />
      </div>
    </section>
  );
}

function Setup() {
  const steps = [
    ['Say hi to Relay', 'on WhatsApp.'],
    ['Send your menu or price list', 'as a photo or a PDF.'],
    ['Add your delivery prices', 'or send your delivery list.'],
    ['Try your shop', 'by sending TEST.'],
    ['Connect your number', 'and start selling.'],
  ];
  return (
    <section className="setup">
      <div className="wrap">
        <Rise><h2 className="setup-h">Open your shop in about <em>5 minutes</em>.</h2></Rise>
        <ol className="setup-row">
          {steps.map(([a, b], k) => (
            <Rise as="li" key={a} delay={k * 0.08}><span className="n">{k + 1}</span><b>{a}</b><span>{b}</span></Rise>
          ))}
        </ol>
      </div>
    </section>
  );
}

const QA: [string, string][] = [
  ['I’m buying. What does Relay cost me?', 'Searching is free. When you buy, you see the full total before you pay. Some sellers add the 4.5% fee to it and some pay it themselves.'],
  ['What if nobody has what I want?', 'Relay asks sellers who might, and messages you when one has it.'],
  ['I sell. What happens when a buyer wants something I haven’t listed?', 'You get a message asking if you have it. Send a photo and the price. The buyer sees it, and it goes into your shop.'],
  ['I already reply my DMs. Why do I need Relay?', 'You can’t reply at 2am, or while you’re busy with another customer. Relay replies for you, so you stop losing those orders.'],
  ['Do I need a website?', 'No. Your shop lives in your WhatsApp chat, so there’s no website to pay for and nothing new to learn.'],
  ['Do my customers need to download anything?', 'No. They chat with your number like they always do.'],
  ['Can I keep my number and my WhatsApp Business app?', 'Yes. You keep your number and keep using the app on your phone.'],
  ['How does Relay stop fake transfers?', 'Each order gets its own exact amount. Relay marks it paid only when that amount reaches your account.'],
  ['Will Smart Reach spam my customers?', 'No. Each customer gets one promo a week at most, and never at night. They can stop updates any time.'],
  ['What does it cost?', 'You pay 4.5% of each paid order, at most ₦4,000. When you don’t sell, you pay nothing. You can pay the fee yourself or add it to your customer’s total.'],
  ['What if my customer wants to talk to me?', 'Relay hands the chat to you and stays quiet until you hand it back.'],
];
function Questions() {
  return (
    <section className="qs">
      <div className="wrap qs-in">
        <Rise className="qs-head"><h2>Your questions, answered.</h2></Rise>
        <div className="thread">
          {QA.map(([q, a]) => (
            <div key={q} className="pair">
              <Rise className="b-q" delay={0.02}>{q}</Rise>
              <Rise className="b-a" delay={0.15}><img src="/logo.png" alt="" width={26} height={26} />{a}</Rise>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Close() {
  const t = useLagosTime();
  return (
    <section className="close">
      <div className="wrap">
        <Rise className="close-in">
          <span className="close-time">It's {t}.</span>
          <h2>Someone is looking for what you sell.</h2>
          <a className="btn btn-lime lg" href={company.ctaHref}>Open my shop free</a>
          <p>You pay nothing until your customer pays you.</p>
        </Rise>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <div className="wrap foot-in">
        <div><a href="#top" className="brand light"><Logo size={36} /><span>Relay</span></a><p className="foot-line">Find it and buy it on WhatsApp.</p></div>
        <div className="foot-col"><h4>Company</h4><p>{company.legalName}</p><p>{company.address}</p><p><a href={`mailto:${company.email}`}>{company.email}</a></p>{company.phone && <p><a href={`tel:${company.phone.replace(/\s/g, '')}`}>{company.phone}</a></p>}</div>
        <div className="foot-col"><h4>Legal</h4><p><a href="/privacy">Privacy policy</a></p><p><a href="/terms">Terms of service</a></p><p><a href="/data-deletion">Delete your data</a></p></div>
      </div>
      <div className="wrap foot-base">
        <span>© {new Date().getFullYear()} {company.legalName}</span>
        <span>WhatsApp is a trademark of Meta Platforms, Inc. Relay is an independent business using the WhatsApp Business Platform.</span>
      </div>
    </footer>
  );
}

export default function App() {
  return (
    <>
      <Strip />
      <main>
        <Opening />
        <Asking />
        <Sellers />
        <Day />
        <Payments />
        <Reach />
        <Status />
        <NoSite />
        <Phrasebook />
        <Cost />
        <Setup />
        <Questions />
        <Close />
      </main>
      <Footer />
      <MobileCta />
    </>
  );
}
