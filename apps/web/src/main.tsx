import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider, Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import '@fontsource-variable/plus-jakarta-sans'
import { api, type Account } from './api'
import { AuthContext, Loading, Shell, useAuth } from './common'
import { GlobalLoadingBar } from './loading'
import { Catalog, Guide, Login, PrintReport, Reader, ShareExchange, Templates } from './portal'
import './styles.css'

const lazyRetry = <T extends React.ComponentType<unknown>>(loader: () => Promise<{ default: T }>) =>
  lazy(async () => {
    try {
      const mod = await loader()
      sessionStorage.removeItem('pansus-chunk-reload')
      return mod
    } catch (error) {
      if (!sessionStorage.getItem('pansus-chunk-reload')) {
        sessionStorage.setItem('pansus-chunk-reload', '1')
        window.location.reload()
        return new Promise<never>(() => {})
      }
      throw error
    }
  })

const Studio = lazyRetry(() => import('./studio'))
const LivePreviewWindow = lazyRetry(() => import('./studio').then(m => ({ default: m.LivePreviewWindow })))
const Profile = lazyRetry(() => import('./profile').then(m => ({ default: m.Profile })))
const Members = lazyRetry(() => import('./profile').then(m => ({ default: m.Members })))

function RequireSession() {
  const { user } = useAuth()
  const { pathname, search } = useLocation()
  if (user === undefined) return <Loading />
  if (user) return <Outlet />
  return <Navigate to={pathname === '/' && !search ? '/masuk' : '/masuk?' + new URLSearchParams({ lanjut: pathname + search })} replace />
}

function Home() {
  const { user } = useAuth()
  return user?.role === 'petugas' ? <Navigate to="/katalog" replace /> : <Reader demo />
}

function App() {
  const [user, setUser] = useState<Account | null>()
  const location = useLocation()
  useEffect(() => { api<Account | null>('/auth/me').then(setUser, () => setUser(null)) }, [])
  useEffect(() => { window.scrollTo(0, 0) }, [location.pathname])
  if (location.pathname.startsWith('/render/')) return <Routes><Route path="/render/:ticket" element={<PrintReport />} /></Routes>
  if (location.pathname.endsWith('/live-preview')) return <AuthContext.Provider value={{ user, setUser }}><GlobalLoadingBar /><Suspense fallback={<Loading />}><Routes>
    <Route element={<RequireSession />}>
      <Route path="/studio/:id/live-preview" element={<LivePreviewWindow />} />
    </Route>
  </Routes></Suspense></AuthContext.Provider>
  return <AuthContext.Provider value={{ user, setUser }}><GlobalLoadingBar /><a className="skip-link" href="#isi-utama">Ke isi utama</a><Shell><Suspense fallback={<Loading />}><Routes>
    <Route path="/masuk" element={<Login />} />
    <Route path="/bagikan" element={<ShareExchange />} />
    <Route path="/d/:slug" element={<Reader />} />
    <Route path="/:slug" element={<Reader />} />
    <Route element={<RequireSession />}>
      <Route path="/" element={<Home />} />
      <Route path="/katalog" element={<Catalog />} />
      <Route path="/template" element={<Templates />} />
      <Route path="/panduan" element={<Guide />} />
      <Route path="/profil" element={<Profile />} />
      <Route path="/pengguna" element={<Members />} />
      <Route path="/studio" element={<Studio />} />
      <Route path="/studio/:id" element={<Studio />} />
      <Route path="*" element={<div className="panel state-panel"><h1>Halaman tidak ditemukan</h1><Link className="button primary" to="/">Kembali ke ringkasan</Link></div>} />
    </Route>
  </Routes></Suspense></Shell></AuthContext.Provider>
}

function RouteFallback() {
  return <main className="main"><div className="panel state-panel">
    <h1>Pembaruan aplikasi tersedia</h1>
    <p>Versi baru Pansus telah diterbitkan. Muat ulang halaman untuk melanjutkan.</p>
    <button type="button" className="button primary" onClick={() => window.location.reload()}>Muat ulang halaman</button>
  </div></main>
}

const router = createBrowserRouter([{ path: '*', element: <App />, errorElement: <RouteFallback /> }])
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />)
