// A network interruption does not invalidate the local credential.
export function requiresLoginPassword(reason: string) {
  return /钥匙串|账号密码|重新输入登录密码|已清除|账号身份|登录账号|会话过期|服务拒绝请求/.test(reason)
}
