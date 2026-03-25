/** @type {import('tailwindcss').Config} */
export default {
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    // NOTE: TailwindCSS v4 — color tokens are defined in src/index.css via @theme {}.
    // The theme.extend.colors block is ignored by v4 and has been removed.
    theme: {},
    plugins: [],
}
