/// <reference types="vite/client" />

declare const __WAO_BUILD_RELEASE__: import('./src/types/featureExplorer').ReleaseEdition

declare module 'virtual:wao-release-history' {
  const history: import('./src/types/featureExplorer').ReleaseEdition[]
  export default history
}
