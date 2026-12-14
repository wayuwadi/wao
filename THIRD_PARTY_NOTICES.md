# 第三方说明

WAO 自有源码采用 MIT。Maven、npm、Cargo、Gradle 依赖仍适用各依赖自己的许可证；发布二进制时应保留所使用依赖的必要版权和许可证声明。

知识库电子表格使用 [Univer](https://github.com/dream-num/univer) 1.1.0 的开源 core、filter、sort presets（Apache-2.0）。其源码及各 npm 包包含原始 LICENSE/NOTICE，分发时保留适用声明；WAO 的 MIT 不替代这些许可证。编辑与公式计算在浏览器运行，不依赖 Univer 云服务。

聊天附件的本地 PDF 渲染使用 [Mozilla PDF.js](https://github.com/mozilla/pdf.js)（Apache-2.0）。随应用分发的渲染器和 Worker 保留上游版权及许可证声明。

`deploy/jenkins/fonts/` 保留的字体不属于 WAO 自有源码，其许可证位于同目录的 `OFL.txt`。历史客户端、图标和生成资源仍保留在仓库中；新增第三方资源时须记录来源和许可证，不能以仓库 MIT 替代原许可。

- ExcelJS — MIT — https://github.com/exceljs/exceljs ：浏览器端 Excel 工作簿导出。
- elkjs 0.12.1 — EPL-2.0（上游提供 GPL-3.0-or-later 作为次级许可证） — https://github.com/kieler/elkjs/tree/624ae90aa37110033a8af59c5ccbb292708b4317 。草图在浏览器 Worker 中使用其分层和树形布局算法。

文件阅读器使用 [CodeMirror 6](https://codemirror.net/)、[Lezer](https://lezer.codemirror.net/) 和 [yaml](https://github.com/eemeli/yaml)。相关包的版权及许可文本随应用保存在 [file-reader.txt](wao-web/public/licenses/file-reader.txt)。

iPhone 通话使用 [WebRTC](https://github.com/stasel/WebRTC) 159.0.0，BSD 许可与版权声明随应用分发，见 [WebRTC-License.txt](wao-ios/Sources/WebRTC-License.txt)。
