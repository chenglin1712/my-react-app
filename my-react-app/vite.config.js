import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import process from 'node:process'

import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// index.html 的防閃白小腳本用 %VITE_ENABLE_DARK_THEME% 取得深色功能旗標（S5-3）。
// 沒設定時 Vite 會在每次建置印出「variable is not defined」警告，先補成空字串（不是 "true" 就等於關）。
process.env.VITE_ENABLE_DARK_THEME ??= ''

// 測試用的環境變數：取自 .env.example（API 路徑），Firebase／Cloudinary 這類要填真實值的欄位用假值。
// 不靠開發機的 .env：CI 與乾淨的 clone 沒有 .env，API 網址會是 undefined、Firebase 初始化失敗（auth 為 undefined）、
// Cloudinary 上傳直接報錯，同一批測試在本機通過、在 CI 卻失敗。固定成同一組值，結果就不隨機器而異。
function testEnv() {
  const values = {}
  const example = readFileSync(fileURLToPath(new URL('./.env.example', import.meta.url)), 'utf8')
  for (const line of example.split(/\r?\n/)) {
    const match = line.match(/^(VITE_[A-Z0-9_]+)=(.*)$/)
    if (match && match[2].trim()) values[match[1]] = match[2].trim()
  }
  for (const key of [
    'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_DATABASE_URL', 'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_STORAGE_BUCKET', 'VITE_FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_APP_ID',
    'VITE_FIREBASE_MEASUREMENT_ID', 'VITE_CLOUDINARY_CLOUD_NAME', 'VITE_CLOUDINARY_UPLOAD_PRESET',
  ]) {
    values[key] ??= `test-${key.toLowerCase()}`
  }
  return values
}

// 開發伺服器的可攜設定（預設值＝本機現況；換電腦只要在 .env 設定，不必改程式）：
//   VITE_PROXY_DJANGO   Django 位址，預設 http://127.0.0.1:8000
//   VITE_PROXY_FASTAPI  FastAPI 位址，預設 http://127.0.0.1:8001
//   VITE_WATCH_POLLING  檔案監看是否用輪詢，預設 true（專案放在網路磁碟時需要）；放在本機硬碟請設 false，較省 CPU
const devEnvFor = (mode) => {
  const fileEnv = loadEnv(mode, process.cwd(), 'VITE_')
  return (name, fallback) => process.env[name] || fileEnv[name] || fallback
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const devEnv = devEnvFor(mode)
  const DJANGO = devEnv('VITE_PROXY_DJANGO', 'http://127.0.0.1:8000')
  const FASTAPI = devEnv('VITE_PROXY_FASTAPI', 'http://127.0.0.1:8001')
  // 專案放在網路磁碟需要輪詢；寫 false／False／0 都會關掉
  const WATCH_POLLING = !['false', '0'].includes(devEnv('VITE_WATCH_POLLING', 'true').toLowerCase())
  return {
  plugins: [react(), tailwindcss()],
  // frontend/ 底下有 src/、components/、hooks/、utils/ 四個平行的頂層目錄
  // （FE-1），彼此之間只能用 `../../components/ui/...` 這種相對路徑互相
  // 引用——路徑深度隨檔案位置變動，看不出被引用的東西到底屬於哪一層，也
  // 讓「把檔案搬到別的資料夾」這件事必須連帶改掉一整批引用。
  //
  // 先把別名接起來（不搬任何檔案、不動任何既有 import），之後要逐步收斂
  // 目錄結構時，搬動的檔案只需要改自己的 import，不會波及引用它的人。
  // 既有的 486 條相對 import 刻意不一次全部機械式改寫——那會製造一次
  // 巨大、無法審閱、且跟真正的重構混在一起的變更；改成「新寫的程式碼一律
  // 用別名，既有檔案在因為別的原因被動到時順手換掉」。
  //
  // vitest 的設定就寫在這個檔案的 `test` 區塊（同一份 resolve 設定），
  // 所以測試環境會自動沿用這裡的別名，不需要另外再設一份。
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./frontend/src', import.meta.url)) },
      { find: '@components', replacement: fileURLToPath(new URL('./frontend/components', import.meta.url)) },
      { find: '@hooks', replacement: fileURLToPath(new URL('./frontend/hooks', import.meta.url)) },
      { find: '@utils', replacement: fileURLToPath(new URL('./frontend/utils', import.meta.url)) },
      // 只用到 svg 渲染且動畫 JSON 沒有 expression，改用精簡版播放器（P1-22）
      { find: /^lottie-web$/, replacement: 'lottie-web/build/player/lottie_light.js' },
    ],
  },
  optimizeDeps: {
    entries: ['index.html'],
  },
  // 這裡原本有一段 manualChunks，把 recharts（圖表）與 tiptap（筆記編輯器）強制拆成 vendor
  // chunk。它們各約 440 KB，只有 /situation 與 /note 兩個路由會用到，本來就已經用 lazy()
  // 切成路由 chunk。但手動指定 chunk 之後，Rollup 把兩個套件裡「被其他程式碼共用的小模組」
  // 也放進 vendor chunk，入口 chunk 於是靜態 import 它們，dist/index.html 因此對
  // vendor-recharts（467 KB）與 vendor-tiptap（433 KB）下 modulepreload：使用者打開首頁
  // 就先下載約 900 KB 與首頁完全無關的程式碼。移除後交給 Rollup 依 dynamic import 自動切分，
  // 這兩個套件只在進入對應路由時才會下載。若之後需要重新手動切分，請先確認
  // dist/index.html 的 modulepreload 清單沒有跟著變長（bundlePreload.test.js 會檢查）。
  test: {
    environment: 'jsdom',
    // 只在 vitest 執行時讀 .env.example：vite build（含 Docker 建置，不一定帶這個檔）不該因它失敗。
    ...(process.env.VITEST ? { env: testEnv() } : {}),
    setupFiles: ['./vitest.setup.js'],
    globals: true,
    css: true,
    // 限定在 frontend/ 底下：firestore.rules.test.js 放在專案根目錄，需要真的連線
    // Firestore emulator（見 @vitest-environment node 註解），不屬於這裡（jsdom）
    // 的一般前端單元測試，要透過 npm run test:rules 另外對著模擬器單獨執行。
    include: ['frontend/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
  },
  server: {
    watch: {
      usePolling: WATCH_POLLING,
      interval: 1000,
    },
    proxy: {
      '/api/v1/vision': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/dictionary': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/translation': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/morphology': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/quiz/compare_audio': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/quiz/generate_quiz_frontend': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/quiz/submit_answer_frontend': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/crawler': {
        target: DJANGO,
        changeOrigin: true,
        secure: false,
      },
      '/AIModel': {
        target: DJANGO,
        changeOrigin: true,
        secure: false,
      },
      '/CrosswordPuzzle': {
        target: DJANGO,
        changeOrigin: true,
        secure: false,
      },
      '/adminapi': {
        target: DJANGO,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/listening': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
      '/api/v1/sentence': {
        target: FASTAPI,
        changeOrigin: true,
        secure: false,
      },
    },
  }
  }
})
