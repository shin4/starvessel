export const settings = {
  // Header and navigation
  title: '设置',
  escHint: 'Esc 返回',
  close: '关闭设置',
  navAria: '设置分区',
  pledge: '零遥测 · 零云账号 · 零云同步。',
  configPathBefore: '配置明文存于 ',
  configPathAfter: '，密钥只进系统钥匙串。',

  // Section 1: models and keys
  keysTitle: '模型与密钥',
  keysAria: '模型凭据与域名绑定',
  forbiddenGet: '警告：检测到 keychain.get',
  keysNote: '密钥保存在系统钥匙串。保存后，界面仅显示脱敏提示。',
  localMagpie: '局域网 Magpie',
  colProvider: '提供方',
  colProtocol: '协议',
  colHostKey: '绑定域名 · 密钥',
  colAction: '操作',
  editing: '编辑中',
  configured: '已配置',
  notConfigured: '未配置',
  apiKeyLabel: (provider: string) => `${provider} API Key`,
  apiKeyPlaceholder: '输入新密钥以更新…',
  hostLabel: '绑定域名（换域名须重授权）',
  hostPlaceholder: 'api.deepseek.com 或 127.0.0.1:3425',
  hostInvalid: '请输入合法的绑定域名（如 api.deepseek.com 或 127.0.0.1:3425，勿带 https:// 或路径）',
  saved: (host: string) => `已保存至系统钥匙串并绑定 ${host}`,
  saveFailed: '写入钥匙串失败',
  cleared: (provider: string) => `已从系统钥匙串清除 ${provider} 凭据`,
  clearKey: '清除当前密钥',
  saveKey: '保存至钥匙串',

  // Section 2: external agents
  peersTitle: '外部协作者',
  peersAria: '外部协同引擎',
  peersNote: '这里只显示本机检测结果，桌面端暂不支持发起委派。',
  peersEmpty: '未检测到外部协作者',
  peerReady: '已就绪',
  peerMissing: '未检测',

  // Section 3: appearance
  themeTitle: '外观',
  themeAria: '外观主题',
  themeLight: '晨纸',
  themeDark: '星夜',
  themeSystem: '跟随系统',

  // Section 4: language
  languageTitle: '语言',
  languageAria: '界面语言',
  languageNote: '只切换界面文案；本地服务的报错与规则提示暂时仍是中文。',
  languageSystem: '跟随系统',
};
