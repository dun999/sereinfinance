/** Inlined in <head>: applies the saved theme before first paint so it never flashes. Dark is the default. */
export const THEME_KEY = "serein-theme-v2";
export const THEME_INIT = `(function(){var d=document.documentElement;try{d.dataset.theme=localStorage.getItem("${THEME_KEY}")==="light"?"light":"dark"}catch(e){d.dataset.theme="dark"}})()`;
