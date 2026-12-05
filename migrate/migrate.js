const oldSite = location.hostname === '4chess.cc';
const params = new URLSearchParams(location.search);
const zh = params.get('lang') === 'zh' || (!params.has('lang') && navigator.language.startsWith('zh'));
const lang = zh ? 'zh' : 'en';
const copy = zh ? {
  title: '把学习记录迁到 ChessDiff',
  description: '通过本地备份文件迁移学习档案、错题及复习进度、棋手体检报告。',
  exportInstructions: '请用以前使用旧站的浏览器和用户配置打开此页。下载备份后，前往新站导入。',
  importInstructions: '先在旧站下载备份，再在此页导入。备份文件只在你的浏览器中读取。',
  old: '前往旧站导出', export: '下载备份', import: '选择备份文件',
  continue: '前往新站导入', studio: '打开 ChessDiff 分析台',
  success: '备份已导入。', exported: '备份已下载，可以前往新站导入。',
  empty: '这个浏览器的旧站没有找到学习记录。请检查是否使用了原来的浏览器配置。',
  error: '未能完成操作。请确认浏览器允许本站保存数据，并选择有效的备份文件。'
} : {
  title: 'Move your study data to ChessDiff',
  description: 'Transfer your study profiles, Mistake Bank progress and Player Checkup reports using a local backup file.',
  exportInstructions: 'Use the browser and browser profile where you studied on the old site. Download the backup, then import it on ChessDiff.',
  importInstructions: 'Download a backup from the old site, then import it here. Your browser reads the file locally.',
  old: 'Open the old site to export', export: 'Download backup', import: 'Choose backup file',
  continue: 'Continue to ChessDiff', studio: 'Open the ChessDiff studio',
  success: 'Backup imported.', exported: 'Backup downloaded. Continue to ChessDiff to import it.',
  empty: 'No study records were found on the old site in this browser profile.',
  error: 'The transfer could not finish. Check that site storage is available and that the file is a valid backup.'
};

document.documentElement.lang = zh ? 'zh-CN' : 'en';
document.title = copy.title + ' · ChessDiff';
document.querySelector('#migration-title').textContent = copy.title;
document.querySelector('#migration-description').textContent = copy.description;
document.querySelector('#migration-instructions').textContent = oldSite ? copy.exportInstructions : copy.importInstructions;
const oldLink = document.querySelector('#migration-old');
oldLink.href = 'https://4chess.cc/migrate/?lang=' + lang;
oldLink.textContent = copy.old;
oldLink.hidden = oldSite;
const action = document.querySelector('#migration-action');
action.textContent = oldSite ? copy.export : copy.import;
action.hidden = false;
const input = document.querySelector('#migration-file');
const next = document.querySelector('#migration-next');
next.href = 'https://chessdiff.com/' + (oldSite ? 'migrate/' : 'analysis/') + '?lang=' + lang;
next.textContent = oldSite ? copy.continue : copy.studio;
const status = document.querySelector('#migration-status');

async function withStore(callback) {
  action.disabled = true;
  let store;
  try {
    const module = oldSite
      ? 'https://chessdiff.com/analysis/study-store.js'
      : '../analysis/study-store.js';
    const { StudyStore } = await import(module);
    store = new StudyStore();
    await store.init();
    if (!store.persistent) throw new Error('Study storage is unavailable');
    await callback(store);
  } catch {
    status.textContent = copy.error;
  } finally {
    store?.close();
    action.disabled = false;
  }
}

if (oldSite) {
  action.onclick = () => withStore(async store => {
    const backup = await store.exportBackup();
    const hasProfiles = backup.profiles.some(profile =>
      profile.id !== 'default' || profile.displayName !== 'Default' ||
      profile.accounts?.length || profile.aliases?.length || profile.defaultElo);
    if (!backup.traps.length && !backup.checkups.length && !hasProfiles) {
      status.textContent = copy.empty;
      return;
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const download = document.createElement('a');
    download.href = url;
    download.download = 'chessdiff-study-backup.json';
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = copy.exported;
    next.hidden = false;
  });
} else {
  action.onclick = () => input.click();
  input.onchange = () => {
    const [file] = input.files;
    input.value = '';
    if (!file) return;
    void withStore(async store => {
      const backup = JSON.parse(await file.text());
      if (!['profiles', 'traps', 'checkups'].every(key => Array.isArray(backup?.[key]))) {
        throw new Error('Invalid study backup');
      }
      await store.importBackup(backup);
      status.textContent = copy.success;
      next.hidden = false;
    });
  };
}
