/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/client/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Instrument-panel palette: dark, calm, with states that read at a glance.
        ink:    { 900: "#0a0e14", 800: "#11161f", 700: "#1a212e", 600: "#242d3d" },
        wire:   { DEFAULT: "#2f3a4d", bright: "#3d4b63" },
        text:   { DEFAULT: "#c9d4e3", dim: "#8695ab", faint: "#5a6778" },
        state: {
          running: "#4ade80",  // green  — on CPU
          ready:   "#60a5fa",  // blue   — runnable, waiting for CPU
          receive: "#a78bfa",  // violet — healthy server idle
          reply:   "#fbbf24",  // amber  — blocked on a reply
          send:    "#fb923c",  // orange — blocked sending
          mutex:   "#f87171",  // red    — contention
          stalled: "#ef4444",  // red    — blocked too long
          dead:    "#4b5563",
        },
      },
      fontFamily: { mono: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"] },
    },
  },
  plugins: [],
};
