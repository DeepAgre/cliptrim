export const projects = [
  {
    name: 'NoteVault', category: 'Private journaling',
    description: 'A guided journal that keeps entries private with JWT authentication and per-user access controls.',
    stack: 'React · FastAPI · PostgreSQL', image: '/images/notevault.webp',
    href: 'https://notevaultspace.vercel.app',
  },
  {
    name: 'Delight Bakehouse', category: 'E-commerce',
    description: 'Customers can place custom bakery orders. Staff manage inventory and review feedback in Sanity.',
    stack: 'React · Node.js · Sanity', image: '/images/bakehouse.webp',
    href: 'https://delightbakehouse.vercel.app',
  },
  {
    name: 'AirForecast Mumbai', category: 'Air quality forecasting',
    description: 'A recurrent neural network forecasts Mumbai’s PM2.5 levels. FastAPI serves predictions using ONNX Runtime.',
    stack: 'Python · FastAPI · React', image: '/images/airforecast.webp',
    href: 'https://predictmumbaiaqi.vercel.app',
  },
  {
    name: 'ClipTrim', category: 'Video tools',
    description: 'Trim videos by timestamp, choose the resolution and share the exported MP4 in a temporary room.',
    stack: 'React · FastAPI · FFmpeg', image: '/images/sakura-fuji.webp',
    href: '#studio',
  },
]

export type Project = typeof projects[number]
