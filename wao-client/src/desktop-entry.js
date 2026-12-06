// Install local storage before the shared router starts its first session lookup.
import { createApp } from 'vue'
import { http } from '../../wao-web/src/api/http'
import axios from "../../wao-web/node_modules/axios/index.js"
import Workspace from './mac/Workspace.vue'
import { installTransport } from './mac/transport'
const host = createApp(Workspace).mount(document.body.appendChild(document.createElement('div')))
window.waoDesktop = host
installTransport(http, host, axios.getAdapter(http.defaults.adapter))
void import('../../wao-web/src/main')
