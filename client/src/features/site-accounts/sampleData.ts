// SAMPLE DATA - only here so the screens can be designed and approved before any real data is connected.
// The sites and division names follow how the company already files its expenses; every amount and
// count below is made up. This whole file is deleted when the real data is connected.

export type Division = { name: string; spent: number; receipts: number }
export type Site = { id: string; name: string; divisions: Division[] }

export const SAMPLE_SITES: Site[] = [
  {
    id: 'kz-residence',
    name: 'KZ Residence Project',
    divisions: [
      { name: 'ReadyMix Works', spent: 58000, receipts: 12 },
      { name: 'Steel Supply', spent: 39500, receipts: 8 },
      { name: 'Concrete Works', spent: 31200, receipts: 32 },
      { name: 'Excavation', spent: 21800, receipts: 13 },
      { name: 'Miscellaneous Supplies', spent: 12400, receipts: 59 },
      { name: 'Waterproof Materials', spent: 12100, receipts: 31 },
      { name: 'Masonry Works', spent: 11900, receipts: 22 },
      { name: 'Swimming Pool', spent: 1900, receipts: 2 },
      { name: 'Plaster Works', spent: 600, receipts: 2 },
    ],
  },
  {
    id: 'btater',
    name: 'Btater Project',
    divisions: [
      { name: 'Tiling Works', spent: 32500, receipts: 56 },
      { name: 'Steel Supply', spent: 20000, receipts: 9 },
      { name: 'Painting Works', spent: 8800, receipts: 10 },
      { name: 'Cladding Works', spent: 6900, receipts: 12 },
      { name: 'Mechanical Works', spent: 6100, receipts: 4 },
      { name: 'Insulation', spent: 2050, receipts: 2 },
      { name: 'Concrete Works', spent: 1900, receipts: 2 },
      { name: 'Miscellaneous Supplies', spent: 1250, receipts: 13 },
      { name: 'Gypsum Works', spent: 1000, receipts: 1 },
      { name: 'Aluminium Works', spent: 1000, receipts: 1 },
      { name: 'Plumbing Works', spent: 830, receipts: 1 },
      { name: 'Excavation', spent: 760, receipts: 2 },
    ],
  },
  { id: 'kayfoun', name: 'Kayfoun Project', divisions: [] },
  {
    id: 'state-house',
    name: 'State House Facade Revival Project',
    divisions: [
      { name: 'Cladding Works', spent: 3400, receipts: 3 },
      { name: 'Painting Works', spent: 1200, receipts: 2 },
    ],
  },
  { id: 'am-apartment', name: 'AM Apartment', divisions: [] },
]
