// Local testing only: fills the Firestore EMULATOR with mock Nigerian shops (food, drinks, alcohol,
// fashion, thrift, beauty, gadgets, groceries), each live with a pretend WhatsApp number, products,
// sections, sizes and delivery areas, so the customer order flow can be tried at /dev/customer and
// the shoppers' search at /dev/shopper. Asked for by the owner on 28 Nov 2026.
// The owner chat still starts as a brand-new owner: these shops belong to one test owner number
// (MOCK_OWNER), opened with /dev/owner?as=<number> to see their order alerts.
//
//   npm run seed:shops            (with `npm run dev` running; re-running skips shops already there,
//                                  but gives their products the photos in mock-photos.ts if they have none)
//
// It refuses to run against anything but the local emulator.
import fs from 'node:fs';
import path from 'node:path';
import { getConfig, type Config } from '../src/config';
import type { Firestore } from '../src/lib/firestore';
import { C, getDb } from '../src/db';
import type { Business, BusinessCategory } from '../src/domain/business';
import { createCategories, createProduct } from '../src/services/catalog';
import { saveZone } from '../src/services/delivery';
import { addShop } from '../src/services/owners';
import { saveWhatsAppConnection } from '../src/services/whatsapp';
import { PHOTOS } from './mock-photos';

export const MOCK_OWNER = '+2348100000000';

type Item = [name: string, naira: number, description?: string, sizes?: string[]];
interface MockShop {
  slug: string; name: string; category: BusinessCategory; city: string; area: string; address: string; landmark?: string;
  fulfilment: 'pickup' | 'delivery' | 'both'; prepTime?: string; interstate?: boolean;
  zones: [match: string, naira: number, timeframe?: string][]; // '' = anywhere else
  sections: Record<string, Item[]>;
}

const S = ['S', 'M', 'L', 'XL'];
const SHOES = ['40', '41', '42', '43', '44', '45'];

export const SHOPS: MockShop[] = [
  // ── Food ──
  { slug: 'yaba-buka', name: 'Yaba Buka & Grill', category: 'food_beverage', city: 'Lagos', area: 'Yaba', address: '14 Herbert Macaulay Way', landmark: 'Tejuosho Market', fulfilment: 'both', prepTime: '30–45 min',
    zones: [['Yaba', 1000], ['Surulere', 1800], ['Ebute Metta', 1500], ['Lagos', 3000]],
    sections: {
      'Rice': [['Jollof Rice', 3500, 'Smoky party jollof with plantain'], ['Fried Rice', 3500, 'With mixed veg and liver'], ['Ofada Rice & Ayamase', 4500, 'Local rice with green pepper stew'], ['White Rice & Stew', 3000]],
      'Swallow & Soup': [['Amala & Ewedu', 3000, 'With gbegiri on request'], ['Pounded Yam & Egusi', 4500], ['Eba & Okra Soup', 3200], ['Semo & Efo Riro', 3500]],
      'Protein': [['Assorted Meat', 1500, 'Shaki, ponmo, beef'], ['Fried Chicken (1 piece)', 2500], ['Fried Fish (Titus)', 2000], ['Goat Meat', 2000], ['Boiled Egg', 400]],
      'Sides': [['Dodo (Plantain)', 800], ['Moi Moi', 1000], ['Coleslaw', 700]],
    } },
  { slug: 'lekki-suya', name: 'Lekki Suya Spot', category: 'food_beverage', city: 'Lagos', area: 'Lekki', address: 'Admiralty Way, Lekki Phase 1', fulfilment: 'both', prepTime: '20–30 min',
    zones: [['Lekki', 1500], ['Ajah', 2500], ['Victoria Island', 2500], ['Ikoyi', 2500]],
    sections: {
      'Suya': [['Beef Suya (small)', 2000], ['Beef Suya (big)', 5000, 'Enough for 3'], ['Chicken Suya', 4500], ['Ram Suya', 6000], ['Kilishi (100g)', 3500]],
      'Grills': [['Asun (Peppered Goat)', 5500], ['Gizdodo', 4000, 'Gizzard and plantain in pepper sauce'], ['Grilled Catfish', 9000], ['Roasted Corn', 800]],
    } },
  { slug: 'ikeja-small-chops', name: 'Mainland Small Chops', category: 'food_beverage', city: 'Lagos', area: 'Ikeja', address: '22 Allen Avenue', fulfilment: 'delivery', prepTime: '1–2 hours',
    zones: [['Ikeja', 1500], ['Ogba', 2000], ['Maryland', 2000], ['Lagos', 3500]],
    sections: {
      'Small Chops': [['Small Chops Pack (50 pcs)', 25000, 'Puff puff, samosa, spring roll, gizzard, chicken'], ['Small Chops Pack (100 pcs)', 45000], ['Puff Puff (20 pcs)', 3000], ['Samosa (10 pcs)', 5000], ['Spring Rolls (10 pcs)', 5000], ['Peppered Gizzard (bowl)', 6000]],
      'Party Trays': [['Jollof Rice Cooler (Small)', 60000, 'Feeds about 20'], ['Fried Rice Cooler (Small)', 60000], ['Peppered Turkey Tray', 45000]],
    } },
  { slug: 'calabar-pot', name: 'Calabar Pot Kitchen', category: 'food_beverage', city: 'Lagos', area: 'Surulere', address: '5 Adeniran Ogunsanya Street', fulfilment: 'both', prepTime: '45–60 min',
    zones: [['Surulere', 1200], ['Yaba', 1800], ['Lagos', 3000]],
    sections: {
      'Soups (with swallow)': [['Afang Soup', 5500], ['Edikang Ikong', 6000], ['Fisherman Soup', 8500, 'Fresh fish, prawns and periwinkle'], ['Banga Soup & Starch', 6000], ['Oha Soup', 5500]],
      'Pepper Soup': [['Goat Meat Pepper Soup', 4500], ['Catfish Pepper Soup', 6000]],
    } },
  { slug: 'wuse-shawarma', name: 'Wuse Shawarma Hub', category: 'food_beverage', city: 'Abuja', area: 'Wuse', address: 'Aminu Kano Crescent, Wuse 2', fulfilment: 'both', prepTime: '15–25 min',
    zones: [['Wuse', 1000], ['Maitama', 1500], ['Garki', 1500], ['Jabi', 2000], ['Abuja', 3000]],
    sections: {
      'Shawarma': [['Chicken Shawarma', 4000], ['Beef Shawarma', 4000], ['Jumbo Mixed Shawarma', 6500, 'Chicken, beef and 2 sausages']],
      'Burgers & Fries': [['Beef Burger', 5000], ['Chicken Burger', 5000], ['Fries', 2000], ['Loaded Fries', 3500]],
    } },
  { slug: 'bodija-bakery', name: 'Bodija Bakery', category: 'food_beverage', city: 'Ibadan', area: 'Bodija', address: 'Bodija Market Road', fulfilment: 'both', prepTime: 'Same day',
    zones: [['Bodija', 800], ['UI', 1200], ['Mokola', 1200], ['Ibadan', 2000]],
    sections: {
      'Bread & Pastries': [['Agege Bread (Big)', 1800], ['Meat Pie', 800], ['Sausage Roll', 600], ['Doughnut', 500], ['Chin Chin (500g)', 2500]],
      'Cakes': [['Birthday Cake', 25000, 'Vanilla or chocolate, write a name on it', ['8 inch', '10 inch', '12 inch']], ['Red Velvet Cake (8 inch)', 30000], ['Banana Bread', 4000]],
    } },
  { slug: 'ph-bole', name: 'Garden City Bole & Fish', category: 'food_beverage', city: 'Port Harcourt', area: 'GRA', address: 'Aba Road, GRA Phase 2', fulfilment: 'both', prepTime: '30 min',
    zones: [['GRA', 1000], ['Rumuola', 1500], ['Trans Amadi', 1500], ['Port Harcourt', 2500]],
    sections: {
      'Bole': [['Bole & Fish', 4500, 'Roasted plantain with croaker and sauce'], ['Bole & Yam', 3000], ['Roasted Yam & Palm Oil Sauce', 2500]],
      'Seafood': [['Point & Kill Catfish', 12000], ['Periwinkle Pepper Soup', 5000], ['Roasted Croaker Fish', 7000]],
    } },
  // ── Drinks ──
  { slug: 'gbagada-zobo', name: 'Zobo & Chapman Co.', category: 'food_beverage', city: 'Lagos', area: 'Gbagada', address: '9 Diya Street, Gbagada Phase 1', fulfilment: 'both', prepTime: '1 hour',
    zones: [['Gbagada', 1000], ['Ikeja', 2000], ['Yaba', 2000], ['Lagos', 3000]],
    sections: {
      'Local Drinks': [['Zobo (50cl)', 1000, 'With pineapple and ginger'], ['Zobo (1 litre)', 1800], ['Kunu (50cl)', 1000], ['Tigernut Drink (Kunun Aya)', 1500], ['Fura da Nono', 2000], ['Palm Wine (1 litre)', 2500]],
      'Mocktails & Juice': [['Chapman', 2500], ['Fresh Pineapple Juice', 2000], ['Watermelon Juice', 2000], ['Green Smoothie', 3500], ['Parfait', 3000]],
    } },
  { slug: 'surulere-drinks', name: 'Owambe Drinks Depot', category: 'food_beverage', city: 'Lagos', area: 'Surulere', address: '40 Bode Thomas Street', fulfilment: 'both', prepTime: 'Same day',
    zones: [['Surulere', 2000], ['Lagos', 5000]],
    sections: {
      'Soft Drinks (crates)': [['Coke (crate of 24)', 9000], ['Fanta (crate of 24)', 9000], ['Malt (pack of 24)', 14000], ['Table Water (pack of 12)', 3000], ['Juice Carton (1L)', 2500]],
      'Beer (crates)': [['Lager Beer (crate of 12)', 14000], ['Stout (crate of 12)', 18000], ['Small Stout (pack of 24)', 16000], ['Beer Can (pack of 6)', 5500]],
      'Party Packs': [['Owambe Drinks Pack (50 guests)', 180000, 'Soft drinks, malt, water and beer, delivered with ice'], ['Ice Block Bag', 1500]],
    } },
  // ── Alcohol ──
  { slug: 'ikoyi-spirits', name: 'Ikoyi Wine & Spirits', category: 'food_beverage', city: 'Lagos', area: 'Ikoyi', address: 'Awolowo Road, Ikoyi', fulfilment: 'both', prepTime: '1–2 hours',
    zones: [['Ikoyi', 2000], ['Victoria Island', 2000], ['Lekki', 3000], ['Lagos', 5000]],
    sections: {
      'Cognac & Whisky': [['Hennessy VS (70cl)', 95000], ['Hennessy VSOP (70cl)', 160000], ['Jameson Irish Whiskey (1L)', 42000], ['Johnnie Walker Black Label (1L)', 65000], ['Glenfiddich 12 (70cl)', 85000]],
      'Wine & Champagne': [['Moët & Chandon Brut', 120000], ['Red Wine (Merlot)', 15000], ['Sweet Red Wine', 9000], ['Prosecco', 25000]],
      'Gin, Vodka & Liqueur': [['Gordon\'s Gin (1L)', 18000], ['Smirnoff Vodka (1L)', 16000], ['Baileys (1L)', 32000], ['Tequila Silver (70cl)', 45000]],
      'Local Spirits': [['Ogogoro (1L)', 4000], ['Schnapps (Ceremony Bottle)', 12000, 'For traditional rites']],
    } },
  { slug: 'ibadan-palmwine', name: 'Oke Ado Palm Wine Joint', category: 'food_beverage', city: 'Ibadan', area: 'Oke Ado', address: 'Oke Ado Junction', fulfilment: 'pickup',
    zones: [],
    sections: { 'Palm Wine & Pepper Soup': [['Fresh Palm Wine (5 litres)', 8000], ['Palm Wine (1 litre)', 2000], ['Burukutu (1 litre)', 2000], ['Goat Meat Pepper Soup', 3500], ['Nkwobi', 5000]] } },
  // ── Fashion ──
  { slug: 'lekki-ankara', name: 'Ankara Couture Lagos', category: 'fashion_retail', city: 'Lagos', area: 'Lekki', address: 'Chevron Drive, Lekki', fulfilment: 'delivery', interstate: true,
    zones: [['Lekki', 2000], ['Lagos', 3500], ['', 6000, '3–5 days']],
    sections: {
      'Gowns': [['Ankara Flare Gown', 28000, 'Ready to wear', S], ['Ankara Maxi Gown', 35000, 'Ready to wear', S], ['Bubu Kaftan', 22000, 'Free size, flows nicely'], ['Adire Shirt Dress', 25000, 'Hand-dyed adire', S]],
      'Two-Piece & Tops': [['Ankara Two-Piece Set', 30000, 'Top and wide-leg trousers', S], ['Peplum Ankara Top', 15000, '', S], ['Ankara Kimono Jacket', 20000, '', S]],
    } },
  { slug: 'garki-agbada', name: 'Agbada House Abuja', category: 'fashion_retail', city: 'Abuja', area: 'Garki', address: 'Area 11, Garki', fulfilment: 'delivery', interstate: true,
    zones: [['Garki', 2000], ['Abuja', 3000], ['', 7000, '3–5 days']],
    sections: {
      'Native Wear': [['Agbada (3-piece)', 85000, 'Embroidered, with trousers and inner top', ['M', 'L', 'XL', 'XXL']], ['Senator Suit', 45000, '', ['M', 'L', 'XL', 'XXL']], ['Kaftan', 35000, '', ['M', 'L', 'XL', 'XXL']], ['Dashiki Shirt', 18000, '', S]],
      'Caps & Accessories': [['Fila (Aso Oke Cap)', 8000], ['Beaded Bracelet', 6000], ['Leather Palm Slippers', 15000, '', SHOES]],
    } },
  { slug: 'surulere-asooke', name: 'Aso Oke & Gele Store', category: 'fashion_retail', city: 'Lagos', area: 'Surulere', address: 'Ojuelegba Road', fulfilment: 'both', interstate: true,
    zones: [['Surulere', 1500], ['Lagos', 3000], ['', 6000, '3–5 days']],
    sections: {
      'Aso Oke': [['Aso Oke Set (Gele, Ipele, Iborun)', 45000], ['Aso Oke for Men (Agbada set)', 75000], ['Aso Ebi Lace (5 yards)', 60000]],
      'Gele': [['Auto-Gele (Ready to wear)', 15000, 'No tying needed'], ['Damask Gele', 9000], ['Gele Tying Service', 5000, 'At your event, Lagos only']],
    } },
  { slug: 'ikeja-sneakers', name: 'Ikeja Sneaker Plug', category: 'fashion_retail', city: 'Lagos', area: 'Ikeja', address: 'Computer Village, Ikeja', fulfilment: 'both', interstate: true,
    zones: [['Ikeja', 1500], ['Lagos', 3000], ['', 5000, '2–4 days']],
    sections: {
      'Sneakers': [['White Low-Top Sneakers', 35000, '', SHOES], ['Black Running Shoes', 40000, '', SHOES], ['High-Top Basketball Sneakers', 55000, '', SHOES], ['Canvas Slip-Ons', 18000, '', SHOES]],
      'Slides & Sandals': [['Leather Slides', 15000, '', SHOES], ['Pam Slippers', 8000, '', SHOES]],
    } },
  // ── Thrift ──
  { slug: 'yaba-thrift', name: 'Yaba Thrift Plug', category: 'fashion_retail', city: 'Lagos', area: 'Yaba', address: 'Tejuosho Market, Yaba', fulfilment: 'both', interstate: true,
    zones: [['Yaba', 1500], ['Lagos', 3000], ['', 5000, '2–4 days']],
    sections: {
      'Tops': [['Vintage Graphic Tee', 6000, 'First grade thrift', S], ['Oversized Flannel Shirt', 8000, '', S], ['Thrift Polo Shirt', 5000, '', S], ['Vintage Football Jersey', 12000, '', S]],
      'Bottoms': [['Thrift Baggy Jeans', 10000, '', ['28', '30', '32', '34', '36']], ['Cargo Pants', 9000, '', ['28', '30', '32', '34', '36']], ['Denim Shorts', 6000, '', ['28', '30', '32', '34']]],
      'Jackets': [['Thrift Denim Jacket', 15000, '', S], ['Vintage Varsity Jacket', 22000, '', S], ['Thrift Hoodie', 10000, '', S]],
    } },
  { slug: 'balogun-bales', name: 'Balogun Okrika Bales', category: 'fashion_retail', city: 'Lagos', area: 'Lagos Island', address: 'Balogun Market, Lagos Island', fulfilment: 'both', interstate: true,
    zones: [['Lagos Island', 3000], ['Lagos', 5000], ['', 10000, '3–5 days']],
    sections: {
      'Bales (wholesale)': [['Bale of Ladies Tops (First Grade)', 180000, 'About 200 pieces'], ['Bale of Men\'s Shirts', 200000], ['Bale of Jeans (Mixed)', 250000], ['Bale of Kids Clothes', 150000]],
      'Bend-Down Select (per piece)': [['Okrika Gown', 4000], ['Okrika Blouse', 2500], ['Okrika Trousers', 3500]],
    } },
  // ── Beauty ──
  { slug: 'lagos-wigs', name: 'Lagos Wig Plug', category: 'beauty_wellness', city: 'Lagos', area: 'Lekki', address: 'Ikota Shopping Complex', fulfilment: 'delivery', interstate: true,
    zones: [['Lekki', 2000], ['Lagos', 3000], ['', 5000, '2–4 days']],
    sections: {
      'Wigs': [['Bone Straight Wig', 120000, 'Human hair, frontal', ['12 inch', '16 inch', '20 inch', '24 inch']], ['Pixie Curls Wig', 65000], ['Bob Wig', 55000, '', ['10 inch', '12 inch', '14 inch']], ['Braided Wig (Knotless)', 45000]],
      'Hair Care': [['Edge Control', 4000], ['Wig Glue', 6000], ['Satin Bonnet', 3000]],
    } },
  { slug: 'abuja-shea', name: 'Shea & Black Soap Naturals', category: 'beauty_wellness', city: 'Abuja', area: 'Jabi', address: 'Jabi Lake Mall area', fulfilment: 'delivery', interstate: true,
    zones: [['Jabi', 1500], ['Abuja', 2500], ['', 4500, '2–4 days']],
    sections: {
      'Skincare': [['Raw Shea Butter (500g)', 5000], ['African Black Soap (Dudu Osun style)', 2500], ['Turmeric Glow Soap', 3500], ['Body Oil (Coconut & Carrot)', 6000], ['Lip Balm', 2000]],
      'Hair': [['Chebe Hair Butter', 8000], ['Hair Growth Oil', 7000]],
    } },
  // ── Gadgets & Groceries ──
  { slug: 'computer-village', name: 'Computer Village Gadgets', category: 'electronics', city: 'Lagos', area: 'Ikeja', address: 'Otigba Street, Computer Village', fulfilment: 'both', interstate: true,
    zones: [['Ikeja', 2000], ['Lagos', 3500], ['', 6000, '2–4 days']],
    sections: {
      'Phones': [['iPhone 13 (UK Used, 128GB)', 520000], ['Samsung Galaxy A15', 210000], ['Tecno Spark 20', 140000], ['Infinix Hot 40', 155000]],
      'Accessories': [['20,000mAh Power Bank', 18000], ['Fast Charger (Type-C)', 8000], ['Wireless Earbuds', 15000], ['Phone Case', 4000], ['Screen Guard', 2500]],
    } },
  { slug: 'mile12-market', name: 'Mile 12 Fresh Foodstuff', category: 'other', city: 'Lagos', area: 'Mile 12', address: 'Mile 12 Market', fulfilment: 'delivery',
    zones: [['Mile 12', 2000], ['Ketu', 2000], ['Lagos', 4000]],
    sections: {
      'Foodstuff': [['Bag of Rice (50kg)', 85000], ['Garri (Paint Bucket)', 6000], ['Beans (Paint Bucket)', 12000], ['Yam (5 tubers)', 15000], ['Palm Oil (5 litres)', 12000]],
      'Fresh Market': [['Basket of Tomatoes', 45000], ['Pepper (Tatashe & Rodo) Mix', 5000], ['Onions (Small Bag)', 15000], ['Plantain Bunch', 8000], ['Ugu Leaves (Bundle)', 1500]],
    } },
];

// The local settings the dev server uses (api/.dev.vars), so the pretend tokens decrypt there.
function devVars(): Record<string, string> {
  const file = path.join(__dirname, '..', '.dev.vars');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

const variantsFor = (sizes: string[], stock: number) => ({
  optionNames: [/inch/.test(sizes[0]) ? 'Length' : 'Size'],
  variants: sizes.map((s, i) => ({ id: `v${i + 1}`, label: s, options: { [/inch/.test(sizes[0]) ? 'Length' : 'Size']: s }, priceKobo: null, stock })),
});

// photos: product name → image URL (main() passes the local copies of PHOTOS; tests pass none).
export async function seedShops(db: Firestore, cfg: Config, say: (line: string) => void = () => {}, photos: Record<string, string> = {}) {
  const at = new Date().toISOString();
  let made = 0, products = 0, photosAdded = 0;
  for (const [i, s] of SHOPS.entries()) {
    const id = `mock-${s.slug}`;
    if (await db.get(db.doc(C.businesses, id))) {
      // Already there: just add the real photos to products that have none yet.
      let added = 0;
      for (const p of await db.query(C.products, [['businessId', '==', id]])) {
        const photo = photos[String(p.name)];
        const now = (p.images as string[] | undefined) ?? [];
        // No photo yet, or still pointing at Wikimedia/Flickr (from before the local copies).
        if (photo && now[0] !== photo && (!now.length || /wikimedia|flickr/.test(now[0]))) { await db.update(db.doc(C.products, p._id), { images: [photo], updatedAt: at }); added++; }
      }
      say(`  · ${s.name} is already there${added ? ` (${added} photos added)` : ''}`);
      photosAdded += added;
      continue;
    }
    const n = String(i + 1).padStart(2, '0');
    const business: Business = {
      id, name: s.name, category: s.category, ownerName: null, city: s.city, area: s.area, address: s.address, landmark: s.landmark ?? null,
      ownerPhone: MOCK_OWNER, status: 'active', timezone: 'Africa/Lagos', hours: null, afterHours: 'orders', fulfilment: s.fulfilment, prepTime: s.prepTime ?? null,
      shipsInterstate: !!s.interstate, interstatePricing: s.interstate ? 'flat' : null, feePayer: 'customer', termsAcceptedAt: at, termsVersion: cfg.TERMS_VERSION,
      businessTypeInferred: false, whatsappDisplayNumber: `+234 802 000 00${n}`, wentLiveAt: at, createdAt: at, updatedAt: at,
    };
    await db.create(db.doc(C.businesses, id), { ...business });
    await addShop(db, MOCK_OWNER, id, { ownerName: null, onboardingStage: 'live' });
    await saveWhatsAppConnection(db, cfg, { businessId: id, wabaId: 'waba-dev', phoneNumberId: `devmock${n}`, accessToken: 'local-log-mode-placeholder' });
    const cats = await createCategories(db, id, Object.keys(s.sections));
    for (const [c, items] of Object.values(s.sections).entries()) {
      for (const [name, naira, description, sizes] of items) {
        const stock = 10 + ((name.length * 7) % 25);
        await createProduct(db, { businessId: id, name, priceKobo: naira * 100, description: description ?? '', images: photos[name] ? [photos[name]] : [], categoryId: cats[c].id, stock: sizes ? null : stock, ...(sizes ? variantsFor(sizes, 6) : {}) });
        products++;
      }
    }
    for (const [z, [match, naira, timeframe]] of s.zones.entries()) {
      await saveZone(db, { id: `${id}-zone-${z + 1}`, businessId: id, name: match || 'Anywhere else in Nigeria', match, feeKobo: naira * 100, timeframe: timeframe ?? '', active: true, priority: match === s.area ? 3 : match === s.city ? 1 : match ? 2 : 0 });
    }
    made++;
    say(`  ✓ ${s.name} (${s.area}, ${s.city})  ${cfg.API_BASE_URL}/dev/customer?wa=23480200000${n}`);
  }
  return { made, products, photos: photosAdded };
}

// Each photo in PHOTOS, downloaded once (slowly: Wikimedia throttles bursts) and kept by the dev
// server (PUT /dev/photo), so the chat shows them from localhost. Already there: not fetched again.
async function localPhotos(base: string, say: (line: string) => void) {
  const { createHash } = await import('node:crypto');
  const out: Record<string, string> = {};
  const byUrl = new Map<string, string>();
  const names = Object.keys(PHOTOS);
  say(`Getting ${names.length} product photos (first time takes a few minutes)…`);
  let fetched = 0, failed = 0;
  for (const name of names) {
    const src = PHOTOS[name].url;
    if (byUrl.has(src)) { out[name] = byUrl.get(src)!; continue; }
    const id = `mock_${createHash('sha1').update(src).digest('hex').slice(0, 16)}`;
    const mine = `${base}/dev/media/devmedia_${id}`;
    if ((await fetch(mine).catch(() => null))?.ok) { out[name] = mine; byUrl.set(src, mine); continue; }
    let img: Response | null = null;
    for (const [i, u] of [src, src, src.replace('/500px-', '/330px-'), src.replace('/500px-', '/330px-')].entries()) {
      img = await fetch(u, { headers: { 'user-agent': 'RelayDevSeed/1.0 (local testing script)' } }).catch(() => null);
      if (img?.ok) break;
      const wait = Math.min(Number(img?.headers.get('retry-after')) || 5 * 2 ** i, 40);
      await new Promise(r => setTimeout(r, wait * 1000));
    }
    const type = img?.headers.get('content-type')?.split(';')[0] ?? '';
    if (!img?.ok || !/^image\/(jpeg|png|webp)$/.test(type)) { failed++; say(`  ✗ no photo for ${name} (try again later)`); continue; }
    const put = await fetch(`${base}/dev/photo/${id}`, { method: 'PUT', headers: { 'content-type': type }, body: await img.arrayBuffer() });
    if (!put.ok) throw new Error(`The dev server refused the photo (${put.status}). Is \`npm run dev\` running?`);
    out[name] = mine; byUrl.set(src, mine); fetched++;
    if (fetched % 20 === 0) say(`  ${fetched} photos so far…`);
    await new Promise(r => setTimeout(r, 1200));
  }
  say(`  ✓ ${Object.keys(out).length} photos ready${failed ? `, ${failed} missing (run it again later for those)` : ''}`);
  return out;
}

async function main() {
  const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error(`Refusing to seed ${host}: this script only writes to the local emulator.`);
  const env = { RELAY_ENV: 'development', FIREBASE_PROJECT_ID: 'demo-relay', FIRESTORE_EMULATOR_HOST: host, ...devVars(), META_SEND_MODE: 'log' };
  try { await fetch(`http://${host}/`); } catch { throw new Error(`The local database isn't running at ${host}. Start it with \`npm run dev\` from the repo root first.`); }
  const cfg = getConfig(env);
  const local = await localPhotos(cfg.API_BASE_URL, line => console.log(line));
  const { made, products, photos } = await seedShops(getDb(env), cfg, line => console.log(line), local);
  console.log(`\n${made} shops and ${products} products added${photos ? `; ${photos} photos added to products already there` : ''}.`);
  console.log(`All shops:        ${cfg.API_BASE_URL}/dev/shops`);
  console.log(`Shopper search:   ${cfg.API_BASE_URL}/dev/shopper`);
  console.log(`Their owner chat: ${cfg.API_BASE_URL}/dev/owner?as=${MOCK_OWNER.slice(1)}  (order alerts; SWITCH between shops)`);
}

if (require.main === module) main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
