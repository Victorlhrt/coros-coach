import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { BootScreen } from './BootScreen'
import { LoginPage } from './pages/LoginPage'
import { ForgotPasswordPage, ResetPasswordPage } from './pages/PasswordPages'
import { OnboardingRunPage } from './pages/OnboardingRunPage'
import { SignupPage } from './pages/SignupPage'

// Le back office (graphiques, tableaux) n'est chargé que par les administrateurs.
const AdminApp = lazy(() => import('./admin/AdminApp'))
// La landing non plus : l'espace coureur n'a pas à les télécharger.
const LandingPage = lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })))
const RunnerApp = lazy(() => import('./runner/RunnerApp'))

export function PlatformApp() {
  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/"
          element={
            <Suspense fallback={<div className="min-h-dvh" />}>
              <LandingPage />
            </Suspense>
          }
        />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/onboarding" element={<OnboardingRunPage />} />
        <Route
          path="/account/*"
          element={
            <Suspense fallback={<BootScreen />}>
              <RunnerApp />
            </Suspense>
          }
        />
        <Route path="/compte/*" element={<LegacyAccountRedirect />} />
        {/* Anciennes adresses en français (liens d'e-mails déjà envoyés) */}
        <Route path="/connexion" element={<LegacyRedirect to="/login" />} />
        <Route path="/inscription" element={<LegacyRedirect to="/signup" />} />
        <Route path="/mot-de-passe-oublie" element={<LegacyRedirect to="/forgot-password" />} />
        <Route path="/reinitialiser" element={<LegacyRedirect to="/reset-password" />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route
          path="/admin/*"
          element={
            <Suspense fallback={<div className="min-h-dvh" />}>
              <AdminApp />
            </Suspense>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

/** Ancienne adresse de l'espace coureur (/compte/…) : mêmes pages sous /account, liens d'e-mails compris. */
const LEGACY_PAGES: Record<string, string> = { profil: 'profile', seance: 'session', objectif: 'goal' }
function LegacyAccountRedirect() {
  const { pathname, search, hash } = useLocation()
  const rest = pathname.replace(/^\/compte\/?/, '').replace(/^(profil|seance|objectif)\b/, (m) => LEGACY_PAGES[m])
  return <Navigate to={`/account/${rest}${search}${hash}`} replace />
}

/** Redirige en gardant la requête (jeton de réinitialisation, `next`…). */
function LegacyRedirect({ to }: { to: string }) {
  const { search, hash } = useLocation()
  return <Navigate to={`${to}${search}${hash}`} replace />
}
