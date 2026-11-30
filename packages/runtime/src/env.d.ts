/// <reference types="vite/client" />
/// <reference path="./types/desktop-bridge.d.ts" />

declare module '*.css?inline' {
  const content: string;
  export default content;
}

declare module '*.yaml?raw' {
  const content: string;
  export default content;
}

declare module '*.yml?raw' {
  const content: string;
  export default content;
}
