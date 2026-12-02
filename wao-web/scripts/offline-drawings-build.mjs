// Publish only the reader's module graph and fonts. The worker installs a complete
// version before making its offline document available to navigation.
export function offlineDrawingsBuild() {
  return {
    name: 'wao-offline-drawing-reader',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find(item => item.type === 'chunk' && item.facadeModuleId?.endsWith('/offlineDrawingsEntry.ts'))
      if (!entry) throw new Error('Missing offline drawing entry')
      const files = new Set()
      const styles = new Set()
      function visit(path) {
        if (files.has(path)) return
        files.add(path)
        const chunk = bundle[path]
        if (chunk?.type !== 'chunk') return
        for (const child of chunk.imports) visit(child)
        for (const css of chunk.viteMetadata?.importedCss ?? []) { styles.add(css); files.add(css) }
        for (const asset of chunk.viteMetadata?.importedAssets ?? []) files.add(asset)
      }
      visit(entry.fileName)
      for (const path of Object.keys(bundle)) {
        if (/^assets\/fonts\/|^assets\/zh-CN[-.]/.test(path)) visit(path)
      }
      this.emitFile({ type: 'asset', fileName: 'assets/offline-drawings.json',
        source: JSON.stringify({ entry: entry.fileName, styles: [...styles], files: [...files] }) })
    },
  }
}
