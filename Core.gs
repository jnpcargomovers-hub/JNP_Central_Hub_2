/**
 * ============================================================================
 *  CORE.gs — paste into the Apps Script of DB_Master (together with Common.gs)
 *  VERSION: 30 Nov 2026 (a) — SPEED: shared sheets read once per dash (Truck_Master 3×→1, Reimbursements 2×→1) + per-section timing (_timing) to measure the real bottleneck; dashboard redesign: Portal Sync 4 files; Rotation TAT + EPOD delivery time + GPS KM in Trips; trips from the UTCL dispatch (100% portal match); archived excluded; approved = paid; partner advance + R&M; Diesel audit; Employee Reimbursement; PMR loading analysis
 *  Login · dropdown masters · photo upload · attendance · approvals inbox
 *  First time: run setupCore() once.
 * ============================================================================
 */
const THIS_DB = 'Master';
const MASTER_ID = '';                 // Core is attached to DB_Master itself — leave blank

const BEFORE_SAVE = {}, AFTER_SAVE = {};

function doPost(e) {
  reimbRegister_();
  return route_(e, {
    login: login_, me: me_, masters: (u) => ({ ok: true, masters: masters_(), access: accessFor_(u), user: publicUser_(u) }),
    upload: upload_, punch: punch_, attendance: attendance_,
    approvers: approvers_, inbox: inbox_, decide: decide_, pay: pay_, dash: dash_, partnerDash: partnerDash_, partnerLogin: partnerLogin_, partnerMe: partnerMe_, partnerList: partnerList_, partnerSave: partnerSave_,
    pmrUpload: pmrUpload_, compList: compList_, compUpdate: compUpdate_, cleanScan: cleanScan_, cleanMerge: cleanMerge_, attRegister: attRegister_, cleanCount: (u) => { cleanCan_(u, 'V'); return Object.assign({ ok: true }, cached_('cleancount', 1800, () => { const s0 = cleanScan_(u); return { dest: s0.dest.groups.length, driver: s0.driver.groups.length }; })); },
  }, ['login', 'partnerLogin']);
}

/* ---------------------------------------------------------------- TRUCK-PARTNER LOGIN (separate from staff) */
function loginGuard_(key) {             // 5 wrong codes → that mobile is locked for 15 minutes
  const c = CacheService.getScriptCache(), k = 'LG_' + key, n = Number(c.get(k) || 0);
  if (n >= 5) throw err_('Too many wrong codes — try again after 15 minutes', 'LOCKED');
  return { fail: () => c.put(k, String(n + 1), 900), ok: () => c.remove(k) };
}
function partnerLogin_(_, req) {
  const mobile = normMobile_(req.mobile), code = String(req.entryCode || '').trim();
  if (!mobile || !code) return { ok: false, error: 'Mobile number and Entry Code are required' };
  let g; try { g = loginGuard_('P' + mobile); } catch (e) { return { ok: false, error: e.message }; }
  const p = partners_().find(x => x.mobile === mobile);
  if (!p || p.status !== 'Active' || !p.entryCode || p.entryCode !== code) {
    g.fail(); audit_(p || null, 'PARTNER', 'LOGIN_FAILED', '', (p ? p.name : 'Unknown ' + mobile), req.device);
    return { ok: false, error: 'Mobile number or Entry Code is wrong' };
  }
  g.ok();
  try { const sh = mtab_('Partners'), f = findRow_(sh, 'Partner_ID', p.id); if (f) writePatch_(sh, f.row, f.head, { Last_Login: new Date() }); } catch (e) { }
  audit_(p, 'PARTNER', 'LOGIN', '', 'OK', req.device);
  return { ok: true, token: signToken_(mobile, Number(setting_('Partner_Session_Days')) || 30, 'P'), partner: { name: p.name, trucks: p.vehicles } };
}
function partnerMe_(u) { return { ok: true, partner: { name: u.name, trucks: u.vehicles } }; }
/** HO only (Level 1): the partner list with codes, for the Manage-partners screen */
function partnerAdmin_(u) { if (u.level !== 'Level 1') throw err_('Only HO can manage partners', 'DENIED'); }
function partnerList_(u) {
  partnerAdmin_(u);
  const own = {}; readTable_(mtab_('Truck_Master')).forEach(t => { const n = normTruck_(t['Vehicle Number']); if (n) own[n] = str_(t['Ownership']); });
  return { ok: true, defaultFee: Number(setting_('Partner_Fee_Per_MT')) || 30, partners: partners_().map(p => ({ id: p.id, name: p.name, mobile: p.mobile, code: p.entryCode, vehicles: p.vehicles, fee: p.fee, status: p.status })),
    trucks: Object.keys(own).sort().map(n => ({ no: n, own: own[n] })) };
}
function partnerSave_(u, req) {
  partnerAdmin_(u);
  const d = req.data || {}, name = str_(d.name).replace(/\s+/g, ' ').slice(0, 60), mobile = normMobile_(d.mobile), code = str_(d.code).replace(/\s+/g, '');
  if (!name) throw err_('Name is required');
  if (!/^[6-9]\d{9}$/.test(mobile)) throw err_('Mobile must be 10 digits');
  if (!/^\d{4,8}$/.test(code)) throw err_('Entry Code must be 4–8 digits');
  if (users_().some(x => x.mobile === mobile)) throw err_('This mobile belongs to a staff login — a partner needs a different number');
  const tm = {}; readTable_(mtab_('Truck_Master')).forEach(t => { const n = normTruck_(t['Vehicle Number']); if (n) tm[n] = 1; });
  const veh = [...new Set(String(d.vehicles || '').split(/[,;\n/\s]+/).map(x => normTruck_(x)).filter(Boolean))];
  const unknown = veh.filter(v => !tm[v]); if (unknown.length) throw err_('Not in Truck Master: ' + unknown.join(', '));
  const fee = str_(d.fee) === '' ? '' : Number(d.fee); if (fee !== '' && (isNaN(fee) || fee < 0 || fee > 500)) throw err_('Fee per MT looks wrong');
  const status = /^inactive/i.test(str_(d.status)) ? 'Inactive' : 'Active';
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = ensureNewTab_(master_(), 'Partners', PARTNER_COLS).sh, all = partners_();
    const clash = all.find(p => p.mobile === mobile && p.id !== str_(d.id)); if (clash) throw err_('Mobile already used for partner ' + clash.name);
    const taken = []; all.forEach(p => { if (p.id !== str_(d.id) && p.status === 'Active') p.vehicles.forEach(v => { if (veh.indexOf(v) >= 0) taken.push(v + ' (' + p.name + ')'); }); });
    if (taken.length && status === 'Active') throw err_('Already linked to another partner: ' + taken.join(', '));
    const row = { Name: name, Mobile: mobile, Entry_Code: code, Vehicles: veh.join(', '), Fee_Per_MT: fee, Status: status, Remark: str_(d.remark).slice(0, 200), Updated_At: new Date(), Updated_By: u.name };
    let id = str_(d.id);
    if (id) { const f = findRow_(sh, 'Partner_ID', id); if (!f) throw err_('Partner not found'); writePatch_(sh, f.row, f.head, row); }
    else { id = newId_('PTR'); appendObj_(sh, Object.assign({ Partner_ID: id, Created_At: new Date(), Created_By: u.name }, row)); }
    bust_('partners');
    audit_(u, 'PTR-01', d.id ? 'EDIT' : 'ADD', id, name + ' · ' + veh.join(', ') + ' · ' + status, req.device);
    return { ok: true, id: id };
  } finally { lock.releaseLock(); }
}

/* ---------------------------------------------------------------- LOGIN */
function login_(_, req) {
  const mobile = normMobile_(req.mobile), code = String(req.entryCode || '').trim();
  if (!mobile || !code) return { ok: false, error: 'Mobile number and Entry Code are required' };
  const u = users_().find(x => x.mobile === mobile);
  // a truck partner typed his number on the STAFF login → send him to the partner login (nothing is logged in here)
  if (!u && partners_().some(x => x.mobile === mobile)) return { ok: false, code: 'PARTNER', error: 'This is a partner number — opening Partner Login…' };
  if (!u || u.status !== 'Active') { audit_(null, 'LOGIN', 'FAILED', '', 'Unknown/inactive ' + mobile, req.device); return { ok: false, error: 'This mobile number is not registered or is inactive' }; }
  if (!u.entryCode || u.entryCode !== code) { audit_(u, 'LOGIN', 'FAILED', '', 'Wrong entry code', req.device); return { ok: false, error: 'Wrong Entry Code' }; }
  const token = signToken_(mobile, Number(setting_('Session_Days')) || 30);
  audit_(u, 'LOGIN', 'LOGIN', '', 'OK', req.device);
  return { ok: true, token: token, user: publicUser_(u), access: accessFor_(u), counts: counts_(u) };
}
function me_(u) { try { partners_(); } catch (e) { } try { sweepApproved_(u); } catch (e) { } return { ok: true, user: publicUser_(u), access: accessFor_(u), counts: counts_(u) }; }   // partners_() also makes the Partners tab if it is missing
/** Optional: run once from the DB_Master script editor (Run ▸ setupPartners) to create the Partners tab right away. Adds only what is missing. */
function setupPartners() {
  const r = ensureNewTab_(master_(), 'Partners', PARTNER_COLS); bust_('partners');
  return r.made ? 'Partners tab created with ' + PARTNER_COLS.length + ' columns' : 'Partners tab already there — nothing changed';
}

/** Badge numbers for the Hub: approvals waiting for me, payments waiting, my attendance today. */
function counts_(u) {
  const q = readCols_(tab_('Approval_Queue'), ['Module_Code', 'Requested_Mobile', 'Approver_Mobile', 'Status']);
  const today = ymd_(new Date());
  const att = readCols_(tab_('Attendance'), ['Date', 'Punch_Type', 'Punch_Time', 'Mobile'], 600).filter(r => r.Mobile === u.mobile && (r.Punch_Time instanceof Date ? Date.now() - r.Punch_Time < 864e5 : ymd_(r.Punch_Time || r.Date) === today));   // last 24 h → green dot stays for 24 h
  const last = att.sort((a, b) => (a.Punch_Time || 0) - (b.Punch_Time || 0)).pop();
  return {
    toApprove: q.filter(r => r.Status === 'Pending' && r.Approver_Mobile === u.mobile).length,
    allPending: u.level === 'Level 1' ? q.filter(r => r.Status === 'Pending').length : 0,
    toPay: payOnApproval_() ? 0 : q.filter(r => r.Status === 'Approved' && REG[r.Module_Code] && REG[r.Module_Code].payable && can_(u, r.Module_Code, 'P')).length, payOnApproval: payOnApproval_(),
    myPending: q.filter(r => r.Status === 'Pending' && r.Requested_Mobile === u.mobile).length,
    punchedIn: !!(last && last.Punch_Type === 'IN'), lastPunch: last ? serial_(last).Punch_Time : ''
  };
}

/* ---------------------------------------------------------------- EDITS IN THE SHEET → phones get them within minutes */
/** Runs by itself whenever someone edits DB_Master by hand: clears the saved copy of the dropdown lists, users and settings. */
function onEdit(e) {
  try { const n = e && e.range ? e.range.getSheet().getName() : ''; if (n && ['Audit_Log', 'Approval_Queue', 'Attendance'].indexOf(n) < 0) refreshCaches(); } catch (x) { /* never block an edit */ }
}

/* ---------------------------------------------------------------- MASTERS (dropdowns — never bank/Aadhaar/salary) */
function masters_() {
  return cached_('masters', 300, () => {
    applyListUpdates_();
    const T = n => readTable_(mtab_(n));
    const lists = {}, lv = mtab_('Lists').getDataRange().getValues();
    for (let c = 0; c < lv[0].length; c++) { const k = str_(lv[0][c]); if (k) lists[k] = lv.slice(1).map(r => str_(r[c])).filter(Boolean); }
    const st = settingsAll_(), pub = ['Company_Name', 'Logo_URL', 'Company_GSTIN', 'Company_Address', 'Company_PAN', 'Transport_Code',
      'Plant_Loading_Mobile', 'Vehicle_Maintenance_Mobile', 'Consignor_Name', 'Consignor_Address', 'Consignor_GSTIN', 'Consignor_PAN',
      'Builty_Terms', 'LR_Prefix', 'Approval_Limit_Dept_Head', 'Repeat_Fault_Window_Days', 'Second_Quote_Above', 'Attendance_Selfie',
      'Tyre_Expected_Life_New', 'Tyre_Expected_Life_Retread', 'Dashboard_Roles', 'Dashboard_Ops_Roles', 'Admin_API_URL', 'Diesel_Rate'];
    const settings = {}; pub.forEach(k => { if (st[k] !== undefined) settings[k] = st[k]; });
    return {
      trucks: T('Truck_Master').filter(r => str_(r['Vehicle Number'])).map(r => ({
        no: normTruck_(r['Vehicle Number']), brand: str_(r['Truck Brand']), tyres: r['Tyres'] || '', capacity: r['Capacity (Tons)'] || '',
        cargo: str_(r['Cargo Type']), compliance: str_(r['Compliance Status']), opStatus: str_(r['Operational_Status']), vstatus: str_(r['Vehicle Status']),
        driver: str_(r['Current_Driver']), odo: r['Last_Odometer_KM'] || '', ownership: str_(r['Ownership']), handover: str_(r['Current_Handover_ID'])
      })),
      drivers: T('Driver_Master').filter(r => str_(r['Driver Name']) && !/^Merged/i.test(str_(r['Status']))).map(r => ({
        name: str_(r['Driver Name']), mobile: normMobile_(r['Mobile No.']), status: str_(r['Status']), cargo: str_(r['Cargo Type']),
        truck: str_(r['Current_Truck']), alt: str_(r['Other_Spellings']), photo: str_(r['Photo_URL'])
      })),
      destinations: T('Destinations').filter(r => str_(r['Destination']) && !/^(Inactive|Merged)/i.test(str_(r['Status']))).map(r => ({
        name: str_(r['Destination']), code: str_(r['Ship_To_Code']), alt: str_(r['Other_Spellings']), km: r['Distance_KM (one way)'] || '', tat: r['Target_TAT_Hrs'] || ''
      })),
      parties: T('Parties').filter(r => str_(r['Party Name']) && str_(r['Status']) !== 'Inactive').map(r => ({
        name: str_(r['Party Name']), alt: str_(r['Other_Spellings']), dest: str_(r['Default Destination']), credit: r['Credit_Days'] || '', address: str_(r['Address']), phone: normMobile_(r['Contact No.'])
      })),
      faults: T('R&M_Master').filter(r => str_(r['Fault_Code'])).map(r => ({
        code: str_(r['Fault_Code']), system: str_(r['System']), name: str_(r['Work / Fault']), hindi: str_(r['Hindi / Local Name']),
        category: str_(r['Repair_Category']), tat: r['Target_TAT_Hrs'] || '', repeat: str_(r['Repeat_Check']), symptom: str_(r['Driver_Symptom (Breakdown Report)'])
      })),
      pm: T('R&M_PM_Schedule').filter(r => str_(r['Check_Code'])).map(r => ({ code: str_(r['Check_Code']), name: str_(r['Check Item']), hindi: str_(r['Hindi']), km: r['Interval_KM'] || '', days: r['Interval_Days'] || '' })),
      parts: T('R&M_Parts').filter(r => str_(r['Part_Code']) && str_(r['Status']) !== 'Inactive').map(r => ({ code: str_(r['Part_Code']), name: str_(r['Part Name']), hindi: str_(r['Hindi / Local']), unit: str_(r['Unit']), rate: r['Std_Rate'] || '' })),
      vendors: T('Vendors').filter(r => str_(r['Vendor Name']) && str_(r['Status']) !== 'Inactive').map(r => ({ name: str_(r['Vendor Name']), type: str_(r['Vendor_Type']), location: str_(r['Location']), usedBy: str_(r['Used_By']) })),
      checklist: T('Handover_Checklist').filter(r => str_(r['Item_Code']) && str_(r['Status']) !== 'Inactive').map(r => ({
        code: str_(r['Item_Code']), group: str_(r['Item_Group']), item: str_(r['Item']), hindi: str_(r['Hindi']), type: str_(r['Check_Type']),
        debitMissing: r['Std_Debit_Missing'] || 0, debitDamaged: r['Std_Debit_Damaged'] || 0, photo: str_(r['Photo_If_Damaged'])
      })),
      users: users_().filter(u => u.status === 'Active').map(u => ({ name: u.name, role: u.role, level: u.level, mobile: u.mobile })),
      lists: lists, settings: settings, version: now_()
    };
  });
}

/* ---------------------------------------------------------------- PHOTO UPLOAD → Google Drive */
function upload_(u, req) {
  const m = String(req.dataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) throw err_('Not an image');
  const bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > 4 * 1024 * 1024) throw err_('Photo too large (max 4 MB)');
  const module = String(req.module || 'GEN').replace(/[^A-Z0-9-]/gi, '');
  const priv = req.private === true || req.private === 'true';     // ID documents (Aadhaar, licence): office folder only, no share link
  const folder = priv ? kycFolder_() : photoFolder_(module);
  const name = [module, Utilities.formatDate(new Date(), TZ, 'yyMMdd-HHmmss'), String(req.label || 'photo').replace(/[^\w-]/g, '_').slice(0, 40), u.name.replace(/\W/g, '')].join('_') + '.jpg';
  const file = folder.createFile(Utilities.newBlob(bytes, m[1], name));
  if (!priv) try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* org may block link sharing */ }
  const id = file.getId();
  return { ok: true, id: id, url: 'https://drive.google.com/file/d/' + id + '/view', thumb: 'https://drive.google.com/thumbnail?id=' + id + '&sz=w600' };
}
function kycFolder_() {
  let id = str_(setting_('KYC_Folder_ID')), f;
  try { f = id ? DriveApp.getFolderById(id) : null; } catch (e) { f = null; }
  if (!f) { f = DriveApp.createFolder('JNP_Driver_KYC (private)'); setSetting_('KYC_Folder_ID', f.getId()); }
  return f;
}
function photoFolder_(module) {
  let rootId = str_(setting_('Photo_Folder_ID')), root;
  try { root = rootId ? DriveApp.getFolderById(rootId) : null; } catch (e) { root = null; }
  if (!root) { root = DriveApp.createFolder('JNP_Photos'); setSetting_('Photo_Folder_ID', root.getId()); }
  const sub = (parent, n) => { const it = parent.getFoldersByName(n); return it.hasNext() ? it.next() : parent.createFolder(n); };
  return sub(sub(root, module), Utilities.formatDate(new Date(), TZ, 'yyyy-MM'));
}

/* ---------------------------------------------------------------- ATTENDANCE (selfie + GPS, any location) */
function punch_(u, req) {
  need_(u, 'ATT-01', 'E');
  const type = String(req.type || '').toUpperCase();
  if (type !== 'IN' && type !== 'OUT') throw err_('Punch type must be IN or OUT');
  const lat = Number(req.lat), lng = Number(req.lng);
  if (!lat || !lng) throw err_('Location not received — allow location for this site and try again');
  const selfieNeeded = String(setting_('Attendance_Selfie') || '').toLowerCase() === 'must';   // optional unless Settings says Must
  if (selfieNeeded && !req.selfieUrl) throw err_('Selfie is required for attendance');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = tab_('Attendance'), now = new Date(), today = ymd_(now);
    const mine = readTable_(sh).filter(r => r.Mobile === u.mobile && ymd_(r.Punch_Time || r.Date) === today).sort((a, b) => a.Punch_Time - b.Punch_Time);
    const last = mine[mine.length - 1];
    if (type === 'IN' && last && last.Punch_Type === 'IN') throw err_('Already punched IN today at ' + Utilities.formatDate(last.Punch_Time, TZ, 'HH:mm'));
    if (type === 'OUT' && (!last || last.Punch_Type !== 'IN')) throw err_('Punch IN first');
    let address = '';
    try { const g = Maps.newGeocoder().reverseGeocode(lat, lng); address = g && g.results && g.results[0] ? g.results[0].formatted_address : ''; } catch (e) { address = ''; }
    const rec = {
      Record_ID: newId_('ATT'), Date: today, Punch_Type: type, Punch_Time: now, User_Name: u.name, Mobile: u.mobile, Role: u.role,
      Department: u.dept, Latitude: lat, Longitude: lng, Accuracy_m: Math.round(Number(req.acc) || 0), Address: address,
      Map_Link: 'https://maps.google.com/?q=' + lat + ',' + lng, Selfie_URL: req.selfieUrl || '',
      Hours_Worked: type === 'OUT' ? round_((now - last.Punch_Time) / 36e5, 2) : '', Device: String(req.device || '').slice(0, 120), Remark: str_(req.remark)
    };
    appendObj_(sh, rec);
    audit_(u, 'ATT-01', 'PUNCH_' + type, rec.Record_ID, address, req.device);
    return { ok: true, record: serial_(rec) };
  } finally { lock.releaseLock(); }
}

/** Own attendance; Level 1 (or V right) can see everyone. */
function attendance_(u, req) {
  need_(u, 'ATT-01', 'E');
  const all = attViewer_(u) && req.all;
  const from = req.from || ymd_(new Date(Date.now() - 6 * 864e5)), to = req.to || ymd_(new Date());
  const rows = readTable_(tab_('Attendance')).filter(r => (all || r.Mobile === u.mobile) && r.Date >= from && r.Date <= to)
    .sort((a, b) => b.Punch_Time - a.Punch_Time).map(serial_);
  return { ok: true, rows: rows, canAll: attViewer_(u) };
}

/* ---------------------------------------------------------------- APPROVALS */
function approvers_(u, req) {
  return { ok: true, approvers: approversFor_(String(req.module), Number(req.amount) || 0, u, req.overLimit === true || req.overLimit === 'Yes') };
}

/* 26 Nov: SHORT PAYMENT FLOW — Settings › Pay_On_Approval (blank / Yes = on). Approved = paid: the request goes straight to Paid when the
 * approver approves (no separate "To pay" step, no UTR). Requests that were approved before, or approved by themselves when HO raised them,
 * are closed the same way the next time anyone opens Approvals or the Hub. Set Pay_On_Approval = No to bring the payment step back. */
function payOnApproval_() { return !/^(no|n|off|0)$/i.test(str_(setting_('Pay_On_Approval'))); }
function markPaid_(u, qs, row, head, q, why) {
  const now = new Date(), code = q.Module_Code;
  writePatch_(qs, row, head, { Status: 'Paid', Paid_By: u.name, Paid_At: now, Payment_Ref: why });
  const src = patchById_(q.Source_Tab, q.Record_ID, { Status: 'Paid', Paid_By: u.name, Paid_At: now, Payment_Mode: 'On approval', Payment_Ref: why, Updated_At: now, Updated_By: u.name });
  try { if (AFTER_PAY[code]) AFTER_PAY[code](u, src, q); } catch (e) { }
  audit_(u, code, 'PAID', q.Record_ID, 'Paid on approval', '');
  return src;
}
/** close every Approved request of a payable module as Paid (runs only when Pay_On_Approval is on) */
function sweepApproved_(u) {
  if (!payOnApproval_()) return 0;
  const qs = tab_('Approval_Queue'), v = qs.getDataRange().getValues(), head = v[0].map(String), si = head.indexOf('Status'), mi = head.indexOf('Module_Code');
  const todo = []; for (let i = 1; i < v.length; i++) if (v[i][si] === 'Approved' && REG[v[i][mi]] && REG[v[i][mi]].payable) todo.push(i);
  if (!todo.length) return 0;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(15000)) return 0;
  try { todo.forEach(i => { const q = {}; head.forEach((h, j) => q[h] = v[i][j]); markPaid_({ name: str_(q.Decided_By) || u.name, mobile: u.mobile, level: u.level, role: u.role }, qs, i + 1, head, q, 'On approval'); }); }
  finally { lock.releaseLock(); }
  return todo.length;
}
/** view: 'toMe' (default) | 'mine' | 'toPay' | 'all' (Level 1) | 'done' */
function inbox_(u, req) {
  need_(u, 'APR-01', 'E');
  try { sweepApproved_(u); } catch (e) { }
  const view = req.view || 'toMe', days = Number(req.days) || 30, since = Date.now() - days * 864e5;
  let rows = readTable_(tab_('Approval_Queue'));
  if (view === 'toMe') rows = rows.filter(r => r.Status === 'Pending' && r.Approver_Mobile === u.mobile);
  else if (view === 'mine') rows = rows.filter(r => r.Requested_Mobile === u.mobile && r.Created_At >= since);
  else if (view === 'toPay') rows = rows.filter(r => r.Status === 'Approved' && REG[r.Module_Code] && REG[r.Module_Code].payable && can_(u, r.Module_Code, 'P'));
  else if (view === 'all') { if (u.level !== 'Level 1') throw err_('Only HO can see all approvals', 'DENIED'); rows = rows.filter(r => r.Status === 'Pending' || r.Created_At >= since); }
  else if (view === 'done') rows = rows.filter(r => r.Decided_By === u.name && r.Decided_At >= since);
  rows.sort((a, b) => (b.Created_At || 0) - (a.Created_At || 0));
  return { ok: true, rows: rows.slice(0, 200).map(serial_) };
}

/** Approve / reject / hold. Only the chosen approver — or any Level 1 — can decide. */
function decide_(u, req) {
  const decision = String(req.decision || '').toLowerCase();
  const map = { approve: 'Approved', reject: 'Rejected', hold: 'On Hold' };
  if (!map[decision]) throw err_('Decision must be approve, reject or hold');
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const qs = tab_('Approval_Queue'), f = findRow_(qs, 'Request_ID', req.requestId);
    if (!f) throw err_('Approval request not found');
    const q = f.obj, code = q.Module_Code;
    if (['Approved', 'Rejected', 'Paid'].indexOf(q.Status) >= 0) throw err_('Already ' + q.Status + ' by ' + q.Decided_By);
    const isChosen = q.Approver_Mobile === u.mobile, isL1 = u.level === 'Level 1';
    if (!isChosen && !isL1) throw err_('This request is waiting for ' + q.Approver_Requested, 'DENIED');
    if (q.Requested_Mobile === u.mobile && !isL1) throw err_('You cannot approve your own request', 'DENIED');
    if (!isL1) {
      const ok = approversFor_(code, Number(q.Amount) || 0, { mobile: q.Requested_Mobile }, false).some(x => x.mobile === u.mobile);
      if (!ok) throw err_('Amount ₹' + q.Amount + ' needs Level 1 approval', 'DENIED');
    }
    const status = map[decision], now = new Date(), remark = str_(req.remark);
    if (decision === 'reject' && !remark) throw err_('Please give a reason for rejecting');
    writePatch_(qs, f.row, f.head, { Status: status, Decided_By: u.name, Decided_At: now, Decision_Remark: remark,
      Response_Hrs: round_((now - q.Created_At) / 36e5, 1) });
    const src = patchById_(q.Source_Tab, q.Record_ID, { Status: status, Approved_By: u.name, Approved_At: now, Approval_Remark: remark, Updated_At: now, Updated_By: u.name });
    if (AFTER_DECIDE[code]) AFTER_DECIDE[code](u, status, src, q);
    audit_(u, code, status.toUpperCase(), q.Record_ID, 'Request ' + q.Request_ID + ' ' + remark, req.device);
    let paid = false;
    if (status === 'Approved' && REG[code] && REG[code].payable && payOnApproval_()) { markPaid_(u, qs, f.row, f.head, Object.assign({}, q, { Decided_By: u.name }), 'On approval'); paid = true; }
    return { ok: true, status: status, paid: paid, request: serial_(Object.assign({}, q, { Status: status, Decided_By: u.name, Decided_At: now, Decision_Remark: remark })),
      record: serial_(src), requester: { name: q.Requested_By, mobile: q.Requested_Mobile } };
  } finally { lock.releaseLock(); }
}

/** Finance marks an approved request as paid (UTR / reference). */
function pay_(u, req) {
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const qs = tab_('Approval_Queue'), f = findRow_(qs, 'Request_ID', req.requestId);
    if (!f) throw err_('Approval request not found');
    const q = f.obj, code = q.Module_Code;
    need_(u, code, 'P');
    if (!REG[code].payable) throw err_('This request has no payment step');
    if (q.Status !== 'Approved') throw err_('Only an Approved request can be marked Paid (now: ' + q.Status + ')');
    const mode = str_(req.mode), ref = str_(req.ref), now = new Date();
    if (!mode) throw err_('Select payment mode');
    if (mode !== 'Cash' && !ref) throw err_('Enter UTR / reference number');
    writePatch_(qs, f.row, f.head, { Status: 'Paid', Paid_By: u.name, Paid_At: now, Payment_Ref: ref });
    const src = patchById_(q.Source_Tab, q.Record_ID, { Status: 'Paid', Paid_By: u.name, Paid_At: now, Payment_Mode: mode, Payment_Ref: ref, Updated_At: now, Updated_By: u.name });
    if (AFTER_PAY[code]) AFTER_PAY[code](u, src, q);
    audit_(u, code, 'PAID', q.Record_ID, mode + ' ' + ref, req.device);
    return { ok: true, record: serial_(src), requester: { name: q.Requested_By, mobile: q.Requested_Mobile } };
  } finally { lock.releaseLock(); }
}

/* What else happens after a decision / payment */
const AFTER_DECIDE = {
  'OPS-04': (u, status, src) => {                    // driver debit from vehicle return
    patchById_('Vehicle_Handover', src.Record_ID, { Debit_Status: status === 'Approved' ? 'Approved' : status === 'Rejected' ? 'Rejected' : 'Proposed' });
    if (status === 'Approved') postLedger_(u, src.Driver_Name, 'Debit-Damage', -Math.abs(Number(src.Proposed_Debit) || 0), 'OPS-04', src.Record_ID, src.Truck_No, src.Debit_Reason || src.New_Damages || src.Missing_Items);
  },
  'RM-03': (u, status, src) => {                     // truck expense linked to a breakdown
    if (status !== 'Approved' || !src.Breakdown_ID) return;
    const sh = tab_('Breakdowns'), f = findRow_(sh, 'Record_ID', src.Breakdown_ID); if (!f) return;
    const ids = str_(f.obj.Linked_Expense_IDs).split(',').map(s => s.trim()).filter(Boolean);
    if (ids.indexOf(src.Record_ID) < 0) ids.push(src.Record_ID);
    writePatch_(sh, f.row, f.head, { Linked_Expense_IDs: ids.join(', '), Repair_Cost: (Number(f.obj.Repair_Cost) || 0) + (Number(src.Amount) || 0) });
  },
  'RM-04': (u, status, src) => { if (status === 'Approved') patchById_('Depot_Indent', src.Record_ID, { Indent_Status: 'Open' }); },
};
const AFTER_PAY = {
  'FIN-01': (u, src) => postLedger_(u, src.Driver_Name, 'Advance Paid', -Math.abs(Number(src.Amount) || 0), 'FIN-01', src.Record_ID, src.Truck_No, src.Advance_Type),
  'FIN-03': (u, src) => postLedger_(u, src.Driver_Name, 'Salary Paid', -Math.abs(Number(src.Net_Payable) || 0), 'FIN-03', src.Record_ID, '', src.Month),
};

/* ---------------------------------------------------------------- DASHBOARD FEED (Level 1 and Level 2 only)
 * One call returns the rows the dashboard needs from all four sheets for a date range.
 * Loader / builty / delivery rows start 35 days earlier so rotation and idle gaps at the start of the range are right. */
/** Who may open the dashboard. Full view (with revenue, rates, costs): Settings › Dashboard_Roles (default MD + Directors).
 *  Operations-only view (no money figures): Settings › Dashboard_Ops_Roles (default nobody). Comma separated role names. */
/** "31", 31, "31 Ton", "31T", "31.5 MT" → 31 / 31.5 ; blank → '' */
function capNum_(v) { const m = String(v === null || v === undefined ? '' : v).replace(/,/g, '.').match(/\d+(\.\d+)?/); return m ? Number(m[0]) : ''; }
/* ---------------------------------------------------------------- NEW ACCESS ROWS (added to Access_Matrix by themselves)
 * Placed under the existing modules. Edit the letters in the sheet any time — this only adds rows that are missing. */
const MATRIX_ADD = [
  // code, tile, module, hindi, { column header (or 'L1' / '*' for any other column): right }
  ['DASH-01', 'Dashboard', 'Dashboard · Operations', 'डैशबोर्ड · ऑपरेशन्स', { L1: 'V', Ops_Head: 'V', 'R&M_Head': 'V', Fin_Head: 'V', Loader: 'V', '*': '-' }],
  ['DASH-02', 'Dashboard', 'Dashboard · Trips', 'डैशबोर्ड · ट्रिप्स', { L1: 'V', Ops_Head: 'V', Loader: 'V', '*': '-' }],
  ['DASH-03', 'Dashboard', 'Dashboard · Fleet & R&M', 'डैशबोर्ड · फ्लीट और R&M', { L1: 'V', Ops_Head: 'V', Loader: 'V', 'R&M_Head': 'V', 'R&M_Staff': 'V', '*': '-' }],
  ['DASH-04', 'Dashboard', 'Dashboard · Explore', 'डैशबोर्ड · एक्सप्लोर', { '*': 'V' }],
  ['DASH-05', 'Dashboard', 'Dashboard · Financial (₹)', 'डैशबोर्ड · फाइनेंस', { L1: 'V', '*': '-' }],
  ['OPS-07', 'Operations', 'Truck Status Board', 'गाड़ी स्थिति', { L1: 'E', Ops_Head: 'E', Loader: 'E', '*': 'V' }],
  ['FIN-05', 'Finance', 'UTCL Portal Sync', 'पोर्टल मिलान', { L1: 'E', Fin_Head: 'E', Ops_Head: 'V', '*': '-' }],
  ['PTR-01', 'Partner', 'Partner Dashboard', 'पार्टनर डैशबोर्ड', { L1: 'V', '*': '-' }],
  ['FIN-06', 'Finance', 'Toll Bill', 'टोल बिल', { L1: 'E', Fin_Head: 'E', '*': '-' }],
  ['FIN-07', 'Finance', 'Trip Advance Sheet (Excel)', 'ड्राइवर एडवांस शीट', { L1: 'V', Fin_Head: 'V', '*': '-' }],
  ['TSK-01', 'General', 'Tasks', 'काम / टास्क', { '*': 'E' }],
  ['ADM-01', 'Operations', 'Challans', 'चालान', { L1: 'E,A', Ops_Head: 'E,A', Fin_Head: 'E,A', 'R&M_Head': 'V', Loader: 'E', '*': '-' }],
  ['ADM-02', 'Operations', 'Extra Diesel', 'अतिरिक्त डीज़ल', { L1: 'E', Ops_Head: 'E', 'R&M_Head': 'E', 'R&M_Staff': 'E', Loader: 'E', Fin_Head: 'V', '*': '-' }],
  ['ADM-03', 'Dashboard', 'Clean names (from Dashboard › Explore)', 'नाम सुधार', { L1: 'E', Ops_Head: 'E', Fin_Head: 'V', '*': '-' }],
  ['ADM-04', 'Admin', 'Employee Reimbursement', 'कर्मचारी खर्च वापसी', { L1: 'E,A,P', Ops_Head: 'E,A', 'R&M_Head': 'E,A', Fin_Head: 'E,A,P', '*': 'E' }],
];
function ensureMatrixRows_(sh, v) {
  const have = {}; v.forEach(r => have[str_(r[0])] = 1);
  const add = MATRIX_ADD.filter(a => !have[a[0]]);
  if (!add.length) return v;
  const head = v[0].map(String);
  const rowsOut = add.map(([code, tile, name, hi, rt]) => head.map((h, c) => c === 0 ? code : c === 1 ? tile : c === 2 ? name : c === 3 ? hi
    : (h.indexOf('Level 1') === 0 && rt.L1) ? rt.L1 : rt[h] !== undefined ? rt[h] : (rt['*'] || '-')));
  // after the last module row of the first block (before the blank rows / LEGEND)
  let last = 1;
  for (let i = 1; i < v.length; i++) { if (/^[A-Z]+-\d\d$/.test(str_(v[i][0]))) last = i + 1; else if (!str_(v[i][0]) && last > 1) break; }
  sh.insertRowsAfter(last, rowsOut.length);
  sh.getRange(last + 1, 1, rowsOut.length, head.length).setValues(rowsOut);
  return sh.getDataRange().getValues();
}

/* ---------------------------------------------------------------- SIMPLER DROPDOWNS (applied ONCE to DB_Master › Lists)
 * Runs one time only (Settings › Lists_Simplified_On is then filled in). After that, edit Lists by hand freely —
 * this never runs again. Old records keep their old wording; only new entries use the short lists. */
const LISTS_NEW = {
  Urgency: ['Truck stopped', 'Normal'],
  Truck_Expense_Head: ['Mechanic / Labour', 'Spare Parts', 'Tyre', 'Battery / Electrical', 'Towing / Crane', 'Service', 'Other'],
  Ops_Expense_Head: ['Toll / FASTag', 'Hamali (Loading / Unloading)', 'Weighbridge', 'Parking', 'Challan (Police / RTO)', 'Office (phone, stationery, upkeep)', 'Staff Food / Travel', 'Other'],
  POD_Status: ['Received - Hard Copy', 'Received - Photo / Soft Copy', 'Pending'],
  Advance_Type: ['Trip Advance', 'Salary Advance', 'Emergency (En Route)', 'Deduction (recover money)'],
  Diesel_Gauge: ['Full', '3/4', '1/2', '1/4', 'Reserve'],
};
function applyListUpdates_() {
  try {
    if (str_(settingFresh_('Lists_Simplified_On'))) return;
    const sh = mtab_('Lists'), head = headOf_(sh), last = Math.max(sh.getLastRow(), 2), changed = [];
    Object.keys(LISTS_NEW).forEach(k => {
      const c = head.indexOf(k); if (c < 0) return;
      const vals = LISTS_NEW[k], rng = sh.getRange(2, c + 1, Math.max(last - 1, vals.length), 1);
      if (rng.setNumberFormat) rng.setNumberFormat('@');            // keeps 3/4 and 1/2 as text, not dates
      rng.setValues(rng.getValues().map((r, i) => [i < vals.length ? vals[i] : '']));
      changed.push(k);
    });
    setSetting_('Lists_Simplified_On', now_());
    audit_(null, 'SETUP', 'LISTS', '', 'Simplified dropdowns: ' + changed.join(', '), '');
  } catch (e) { /* never block the app */ }
}

/** Dashboard: which of the 4 sections this user may open (Access_Matrix DASH-01…04) and whether ₹ figures are shown. */
const DASH_SECTIONS = { 'DASH-05': 'finance', 'DASH-01': 'overview', 'DASH-02': 'trips', 'DASH-03': 'fleet', 'DASH-04': 'explore' };
function dashSections_(u) { return Object.keys(DASH_SECTIONS).filter(c => rightsOf_(u, c).length).map(c => DASH_SECTIONS[c]); }
function dashAccess_(u) {
  // Entries can be a role (CEO, Dir_1, Ops_Head…), a user name (Ganesh) or a mobile number. Not case sensitive.
  const list = k => String(setting_(k) || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
  const me = [u.role, u.name, u.mobile].map(x => String(x || '').toUpperCase());
  const hit = l => l.some(x => me.indexOf(x) >= 0 || (x.replace(/\D/g, '').length >= 10 && x.replace(/\D/g, '').slice(-10) === u.mobile));
  const full = list('Dashboard_Roles');
  if (full.length ? hit(full) : u.level === 'Level 1') return 'full';      // no setting = every Level 1 user
  if (hit(list('Dashboard_Ops_Roles'))) return 'ops';
  return '';
}
function dash_(u, req) {
  const secs = dashSections_(u);
  let access = dashAccess_(u);
  if (!secs.length && !access) throw err_('Dashboard is not given to you — ask HO (Access_Matrix › DASH rows)', 'DENIED');
  const hasFin = rightsOf_(u, 'DASH-05').length > 0, rowFin = !!(matrix_().modules['DASH-05']);
  access = (rowFin ? hasFin : access === 'full') ? 'full' : 'ops';      // ₹ figures = whoever has DASH-05 (Level 1)
  req.sections = secs.length ? secs : (access === 'full' ? ['finance', 'overview', 'explore', 'trips', 'fleet'] : ['overview', 'explore', 'trips', 'fleet']);
  if (req.sections.some(x => x === 'trips' || x === 'fleet' || x === 'overview') && req.sections.indexOf('loading') < 0) req.sections = req.sections.concat('loading');
  if (req.sections.some(x => x === 'trips' || x === 'fleet' || x === 'overview') && req.sections.indexOf('diesel') < 0) req.sections = req.sections.concat('diesel');   // 26 Nov: Diesel audit   // 23 Nov: Loading analysis (UTCL PMR)
  if (req.fresh) { const o = dashBuild_(u, req, access); o.sections = req.sections; return o; }
  let ver = ''; try { ver = str_(settingFresh_('Portal_Data_Version')); } catch (e) { }      // 25 Nov: a portal upload / sync changes this → fresh numbers at once
  const out = cached_('dash_' + Utilities.base64EncodeWebSafe(JSON.stringify([access, req.from || '', req.to || '', ver])).slice(0, 200), 180, () => dashBuild_(u, req, access));
  out.sections = req.sections;
  return out;
}
function dashBuild_(u, req, access) {
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.to) ? req.to : ymd_(new Date());
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.from) ? req.from : ymd_(new Date(Date.now() - 29 * 864e5));
  const pre = ymd_(new Date(new Date(from + 'T00:00:00').getTime() - 35 * 864e5));
  const post = ymd_(new Date(new Date(to + 'T00:00:00').getTime() + 20 * 864e5));
  const isD = v => !!v && typeof v === 'object' && typeof v.getTime === 'function';
  const dmy = v => { const m = String(v || '').trim().match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2}))?/); if (!m) return String(v || ''); const p = n => ('0' + n).slice(-2); return m[3] + '-' + p(m[2]) + '-' + p(m[1]) + (m[4] ? 'T' + p(m[4]) + ':' + m[5] : ''); };
  const day = v => isD(v) ? Utilities.formatDate(new Date(v.getTime()), TZ, 'yyyy-MM-dd') : dmy(v).slice(0, 10);
  const ts = v => isD(v) ? Utilities.formatDate(new Date(v.getTime()), TZ, "yyyy-MM-dd'T'HH:mm") : (v ? dmy(v).replace(' ', 'T').slice(0, 16) : '');
  const pick = (rows, cols, keep) => rows.filter(keep).map(r => cols.map(c => (isD(r[c]) || (/(_At|Date)$/.test(c) && r[c]) ? ts(r[c]) : r[c] === undefined ? '' : r[c])));
  const _t = {};   // 30 Nov: per-section timing (ms) so the real bottleneck is measured, not guessed — returned as _timing
  const safe = (name, fn) => { const s = Date.now(); try { return fn(); } catch (e) { return { cols: [], rows: [], error: e.message }; } finally { _t[name] = (_t[name] || 0) + (Date.now() - s); } };
  const T = (tab, cols, keep) => safe(tab, () => ({ cols: cols, rows: pick(readTable_(tab_(tab)), cols, keep) }));
  // 30 Nov SPEED: read each shared sheet ONCE per dash (Truck_Master was read 3×, Reimbursements 2×)
  let _trucks = null; const truckRows = () => { if (!_trucks) { const r = safe('truckMaster', () => readTable_(mtab_('Truck_Master'))); _trucks = Array.isArray(r) ? r : []; } return _trucks; };
  let _reimb = null; const reimbRows = () => { if (!_reimb) { const r = str_(setting_('Admin_DB_ID')) ? safe('reimb', () => { const sh = ss_('Adm').getSheetByName('Reimbursements'); return sh ? readTable_(sh) : []; }) : []; _reimb = Array.isArray(r) ? r : []; } return _reimb; };
  const inR = (v, a, b) => { const d = day(v); return d >= a && d <= b; };
  const out = {
    ok: true, from: from, to: to, generated: now_(),
    loader: T('Loader_Entries', ['LR_No', 'Created_At', 'Trip_Date', 'Truck_No', 'Driver_Name', 'Destination', 'Start_KM', 'Diesel_Ltr', 'Rate', 'Trip_Advance', 'Created_By', 'DI_No', 'Party', 'Actual_Qty_MT', 'Grade', 'Segment', 'PGI_At', 'EPOD_Status', 'EPOD_At', 'Freight_Amount', 'Final_Freight', 'Bill_No', 'Portal_Synced_At', 'DEF_Ltr', 'Diesel_Rate', 'DEF_Rate', 'Est_KM', 'Adv_Fixed', 'Adv_Kharcha', 'Adv_Unloading', 'Adv_Standard', 'DI_Count', 'Warai', 'Material_Mix', 'Diesel_Norm'], r => inR(r.Trip_Date || r.Created_At, pre, to)),
    builty: T('Builty_Entries', ['LR_No', 'Created_At', 'Consignee', 'Grade', 'Load_Type', 'Qty_MT', 'Freight_Type'], r => inR(r.Created_At, pre, post)),
    indent: T('Indent_Entries', ['LR_No', 'Created_At', 'Unloaded_At', 'Qty_Issued_MT', 'Qty_Delivered_MT', 'Shortage_KG', 'POD_Status'], r => inR(r.Created_At, pre, post)),
    breakdowns: T('Breakdowns', ['Record_ID', 'Created_At', 'Truck_No', 'Driver_Name', 'Symptom', 'Fault_Code', 'Breakdown_Status', 'Back_On_Road_At', 'Downtime_Hrs', 'Repeat_Flag', 'Repair_Location', 'Repair_Cost', 'Off_Road_Type', 'Location', 'Vendor'],
      r => !r.Back_On_Road_At || (day(r.Created_At) <= to && day(r.Back_On_Road_At) >= from)),   // still-open records always come, whatever the dates
    maintenance: T('Maintenance_Records', ['Created_At', 'Truck_No', 'Record_Type', 'Fault_Code', 'PM_Check_Codes', 'Total_Cost', 'Repair_TAT_Hrs', 'Repeat_Flag', 'Vendor'], r => inR(r.Created_At, from, to)),
    truckExp: T('Truck_Expenses', ['Created_At', 'Truck_No', 'Expense_Head', 'Amount', 'Status', 'Fault_Code'], r => inR(r.Created_At, from, to)),
    opsExp: T('Ops_Expenses', ['Created_At', 'Truck_No', 'Expense_Head', 'Amount', 'Status'], r => inR(r.Created_At, from, to)),
    tyreEv: T('Tyre_Events', ['Created_At', 'Truck_No', 'Event_Type', 'Serial_No', 'Position', 'From_Position', 'From_Truck', 'Tread_Depth_mm', 'Odometer_KM', 'Reason', 'Vendor', 'Cost'], r => inR(r.Created_At, from, to)),
    // 29 Nov (step 3): R&M tab — vehicle inspections + fitted-tyre register per Active truck
    inspections: safe('ins', () => str_(setting_('RM_DB_ID')) ? T('Vehicle_Inspections', ['Created_At', 'Truck_No', 'Inspection_Type', 'Odometer_KM', 'Items_Issue', 'Critical_Issues', 'Major_Issues', 'Open_Issues', 'Score_Pct', 'Result', 'Issues_Summary'], r => inR(r.Created_At, pre, to)) : { cols: [], rows: [] }),
    tyreMaster: safe('tm', () => str_(setting_('RM_DB_ID')) ? T('Tyre_Master', ['Tyre_ID', 'Serial_No', 'Brand', 'Size', 'Tyre_Type', 'Current_Truck', 'Current_Position', 'Status', 'Total_KM_Run', 'Last_Tread_mm', 'Cost_Per_KM'], r => str_(r.Current_Truck) || /fit/i.test(str_(r.Status))) : { cols: [], rows: [] }),
    trips: T('Trips', ['Trip_ID', 'LR_No', 'Truck_No', 'Driver_Name', 'Destination', 'Party', 'Qty_MT', 'Remark', 'Stage', 'Stage_At', 'Location', 'Order_At', 'Loaded_At', 'Reached_At', 'Unloaded_At', 'Returned_At', 'Wait_Loader_Hrs', 'Travel_Hrs', 'Unload_Hrs', 'Return_Hrs', 'Trip_Hrs', 'Escalations', 'Closed_How', 'Skipped_Steps', 'At_Loading_At', 'To_Loading_Hrs', 'Loading_Hrs'],
      r => r.Trip_ID && (r.Stage !== 'DONE' || inR(r.Order_At, pre, to))),
    handover: T('Vehicle_Handover', ['Created_At', 'Handover_Type', 'Truck_No', 'Driver_Name', 'Reason', 'Proposed_Debit', 'Status'], r => inR(r.Created_At, pre, to)),
    trucks: safe('t', () => truckRows().filter(r => str_(r['Vehicle Number']) && !/archiv/i.test(str_(r['Vehicle Status']))).map(r => ({
      no: normTruck_(r['Vehicle Number']), cap: capNum_(r['Capacity (Tons)']), cargo: str_(r['Cargo Type']).toUpperCase(), own: str_(r['Ownership']),
      status: str_(r['Operational_Status']), compliance: str_(r['Compliance Status']), vstatus: str_(r['Vehicle Status']), odo: Number(r['Last_Odometer_KM']) || '',
      svcKm: Number(r['Service_Interval_KM']) || '', lastSvc: Number(r['Last_Service_KM']) || '', budget: Number(r['Monthly_RM_Budget']) || '', driver: str_(r['Current_Driver']) }))),
    dests: safe('d', () => readTable_(mtab_('Destinations')).filter(r => str_(r['Destination'])).map(r => ({ name: str_(r['Destination']), km: Number(r['Distance_KM (one way)']) || '', tat: Number(r['Target_TAT_Hrs']) || '' }))),
    pendingLR: safe('p', () => pendingLRs_()),
    // 26 Nov: the UTCL dispatch itself — ONE row per DI (by PGI date). The dashboard counts trips from THIS, so its numbers equal the portal report exactly.
    dispatch: safe('disp', () => {
      const archived = {}; try { truckRows().forEach(r => { if (/archiv/i.test(str_(r['Vehicle Status']))) archived[normTruck_(r['Vehicle Number'])] = 1; }); } catch (e) { }
      const okF = v => { const x = num_(v); return x > 0 && x <= 500000 ? x : 0; };
      const kmOf = o => { for (const k in o) if (/gps\s*lead/i.test(k)) { const x = num_(o[k]); if (x > 0) return x; } return 0; };
      const frBy = {}, kmBy = {}; portalRead_('followup').forEach(f => { const di = portalDI_(f['DI No']), lr = portalLR_(f['LR No']), t = normTruck_(f['Truck No']), fr = okF(f['Final Freight']) || okF(f['Freight Amount']), km = kmOf(f);
        if (fr) { if (di) frBy['D' + di] = fr; if (lr) frBy['L' + lr + '|' + t] = fr; }
        if (km) { if (di) kmBy['D' + di] = km; if (lr) kmBy['L' + lr + '|' + t] = km; } });
      // 29 Nov (step 2): ePOD report gives the delivery date-time and received qty, keyed by DI Number.
      const epBy = {}; try { portalRead_('epod').forEach(e => { const di = portalDI_(e['DI Number']); if (!di) return; const at = portalDate_(e['Date & time of Confirmation'], false); epBy['D' + di] = { at: at ? ts(at) : '', recd: num_(e['Received Qty (MT)']) || '' }; }); } catch (e) { }
      const out = [];
      portalRead_('dispatch').forEach(r => {
        const pgi = portalDate_(r['PGI Date'], true); if (!pgi) return; const d = day(pgi); if (d < pre || d > to) return;
        const di = portalDI_(r['DI No']), lr = portalLR_(r['LR No']), t = normTruck_(r['Truck No']); if (archived[t]) return;
        const ep = epBy['D' + di] || null, epAt = ep && ep.at ? ep.at : (portalDate_(r['EPOD Date'], false) ? ts(portalDate_(r['EPOD Date'], false)) : '');
        out.push([di, lr, t, ts(pgi), num_(r['Quantity']) || 0, str_(r['Destination']), str_(r['Sold To Party']), str_(r['Segment']), str_(r['Grade-Pack']), /^Y/i.test(str_(r['EPOD Status'])) ? 'Y' : '', frBy['D' + di] || frBy['L' + lr + '|' + t] || 0, epAt, ep ? ep.recd : '', kmBy['D' + di] || kmBy['L' + lr + '|' + t] || '']);
      });
      return { cols: ['DI', 'LR', 'Truck', 'PGI', 'Qty', 'Dest', 'Party', 'Segment', 'Grade', 'EPOD', 'Freight', 'EPODAt', 'Recd', 'KM'], rows: out };
    }),
    archived: safe('arch', () => { const a = []; try { truckRows().forEach(r => { if (/archiv/i.test(str_(r['Vehicle Status']))) a.push({ no: normTruck_(r['Vehicle Number']), cap: capNum_(r['Capacity (Tons)']), own: str_(r['Ownership']), vstatus: str_(r['Vehicle Status']), status: str_(r['Operational_Status']), compliance: str_(r['Compliance Status']), odo: Number(r['Last_Odometer_KM']) || '', driver: str_(r['Current_Driver']) }); }); } catch (e) { } return a; }),
    fuelRates: safe('f', () => { const sh = master_().getSheetByName('Fuel_Rates'); return sh ? readTable_(sh).filter(r => num_(r.Rate_Per_Ltr) > 0 && !/Inactive/i.test(str_(r.Status))).map(r => ({ at: ts(r.Effective_From), fuel: /DEF/i.test(str_(r.Fuel)) ? 'DEF' : 'Diesel', rate: num_(r.Rate_Per_Ltr), supplier: str_(r.Supplier) })) : []; }),
    extraDiesel: str_(setting_('Admin_DB_ID')) ? T('Extra_Diesel', ['Diesel_Date', 'Created_At', 'Truck_No', 'Driver_Name', 'Litres', 'Rate', 'Amount', 'Reason', 'Odometer_KM'], r => inR(r.Diesel_Date || r.Created_At, from, to)) : { cols: [], rows: [] },
    reimbRM: safe('rm', () => reimbRows().filter(r => r.Category === 'R&M' && /Approved|Paid/.test(str_(r.Status)) && r.Truck_No && inR(r.Expense_Date || r.Created_At, from, to))
      .map(r => ({ Created_At: ts(r.Expense_Date || r.Created_At), Truck_No: normTruck_(r.Truck_No), Expense_Head: 'Reimbursement · ' + str_(r.Sub_Type), Amount: num_(r.Amount) || 0, Status: str_(r.Status), Fault_Code: '' }))),
    // 29 Nov (step 5): non-truck (admin / office) spend — Admin-category reimbursements, for the Financial truck-vs-non-truck split (same Reimbursements read as reimbRM)
    nonTruckExp: safe('nte', () => reimbRows().filter(r => /Admin|Documentation|Other/.test(str_(r.Category)) && !(str_(r.Category) === 'R&M') && !str_(r.Truck_No) && /Approved|Paid/.test(str_(r.Status)) && inR(r.Expense_Date || r.Created_At, from, to))
      .map(r => ({ Created_At: ts(r.Expense_Date || r.Created_At), Category: str_(r.Category), Head: str_(r.Sub_Type) || str_(r.Category), Amount: num_(r.Amount) || 0, Status: str_(r.Status), Employee: str_(r.Employee_Name) }))),
    pmr: safe('pmr', () => { try { pmrSync_(); } catch (e) { } return pmrRows_(pre, to); }),
    settings: { Diesel_Targets: setting_('Diesel_Targets') || '', Loading_Targets: setting_('Loading_Targets') || '', Trip_Targets: setting_('Trip_Targets') || '', Diesel_Rate: setting_('Diesel_Rate') || '', Fleet_Uptime_Target: setting_('Fleet_Uptime_Target') || '', Repeat_Fault_Window_Days: setting_('Repeat_Fault_Window_Days') || 15 },
    _timing: _t,   // 30 Nov: ms per section (reference; filled as sections run) — read to see the real bottleneck
  };
  _t._total = Object.keys(_t).reduce((s, k) => s + (k === '_total' ? 0 : _t[k]), 0);
  // 23 Nov: R&M money paid by staff and reimbursed counts as the truck's expense
  if (Array.isArray(out.reimbRM) && out.reimbRM.length && out.truckExp && out.truckExp.cols) out.reimbRM.forEach(o => out.truckExp.rows.push(out.truckExp.cols.map(c => o[c] === undefined ? '' : o[c])));
  delete out.reimbRM;
  out.access = access;
  if (access !== 'full') {                       // strip money for the operations-only view
    const strip = (t, cols) => { if (!t || !t.cols) return; cols.forEach(c => { const i = t.cols.indexOf(c); if (i >= 0) t.rows.forEach(r => r[i] = ''); }); };
    strip(out.loader, ['Rate', 'Trip_Advance', 'Freight_Amount', 'Final_Freight', 'Diesel_Rate', 'DEF_Rate', 'Adv_Fixed', 'Adv_Kharcha', 'Adv_Unloading', 'Adv_Standard']); out.fuelRates = []; strip(out.breakdowns, ['Repair_Cost']); strip(out.maintenance, ['Total_Cost']);
    strip(out.truckExp, ['Amount']); strip(out.opsExp, ['Amount']); strip(out.extraDiesel, ['Amount']); strip(out.tyreEv, ['Cost']); strip(out.handover, ['Proposed_Debit']); strip(out.dispatch, ['Freight']); strip(out.nonTruckExp, ['Amount']); strip(out.tyreMaster, ['Cost_Per_KM']);
    out.trucks.forEach(t => t.budget = '');
  }
  audit_(u, 'DASH', 'VIEW', '', from + ' to ' + to + ' (' + access + ')', req.device);
  return out;
}


/* ---------------------------------------------------------------- EMPLOYEE REIMBURSEMENT (ADM-04) — same registration as in Admin.gs
 * so approvals, payment and the dashboard here know the module (Common.gs stays unchanged). */
function reimbRegister_() {
  if (SCHEMAS.Reimbursements) return;
  const input = ['Category', 'Sub_Type', 'Expense_Date', 'Amount', 'Truck_No', 'Driver_Name', 'From_Place', 'To_Place', 'Travel_Mode', 'KM', 'From_Date', 'To_Date', 'City',
    'Challan_No', 'Vendor', 'Bill_No', 'Description', 'Bill_Photo_URL', 'Approver_Requested'];
  SCHEMAS.Reimbursements = { db: 'Adm', input: input,
    cols: COMMON_COLS.concat(['Employee_Name', 'Employee_Mobile'], input.slice(0, -1), ['Nights', 'Challan_ID', 'Approver_Requested', 'Status', 'Approval_Level', 'Approved_By', 'Approved_At', 'Approval_Remark',
      'Paid_By', 'Paid_At', 'Payment_Mode', 'Payment_Ref', 'Updated_At', 'Updated_By']) };
  REG['ADM-04'] = { tab: 'Reimbursements', prefix: 'RMB', approval: 'amount', amountField: 'Amount', payable: true };
  // approved → a challan the employee paid is closed in Challans; paid → money the employee gave a driver goes to the driver's ledger
  AFTER_DECIDE['ADM-04'] = (u, status, src) => {
    if (status !== 'Approved' || !src || !src.Challan_ID) return;
    try { patchById_('Challans', src.Challan_ID, { Status: 'Paid', Paid_Amount: Number(src.Amount) || '', Paid_At: src.Expense_Date || new Date(), Paid_By: src.Employee_Name, Payment_Mode: 'Paid by employee (reimbursement)', Payment_Ref: src.Record_ID, Updated_At: new Date(), Updated_By: u.name }); } catch (e) { }
  };
  AFTER_PAY['ADM-04'] = (u, src) => {
    if (src && src.Sub_Type === 'Driver advance paid' && src.Driver_Name) postLedger_(u, src.Driver_Name, 'Advance Paid', -Math.abs(Number(src.Amount) || 0), 'ADM-04', src.Record_ID, src.Truck_No, 'Paid by ' + src.Employee_Name + ' (reimbursed)');
  };
}

/* ---------------------------------------------------------------- UTCL PMR (plant movement report) → loading analysis
 * The portal keeps only the last 7 days. Ops pastes the PMR file into JNP_Ops_DB › "PMR Paste" (A1, whole file) or uploads it
 * on Dashboard › Loading. Every trip is kept for good in JNP_Ops_DB › PMR_History (one row per Trip ID, later copies update it).
 * ------------------------------------------------------------------------------------------------ */
const PMR_PASTE = 'PMR Paste', PMR_HIST = 'PMR_History';
const PMR_FIELDS = [   // [our column, PMR header(s)]
  ['Trip_ID', ['Trip ID']], ['Truck_No', ['Vehicle Number']], ['Delivery_No', ['Delivery Number']], ['Delivery_At', ['Delivery Date']],
  ['Ready_Queue_At', ['Ready Queue Date Time']], ['YardIn', ['YardIn']], ['YardOut', ['YardOut']], ['GateIn', ['GateIn']], ['TareWeight_At', ['TareWeight']],
  ['LoadingIn', ['LoadingIn']], ['LoadingOut', ['LoadingOut']], ['GrossWeight_At', ['GrossWeight']], ['GateOut', ['GateOut']], ['PGI_At', ['PGI Date']],
  ['Net_Weight', ['Net Weight']], ['Qty', ['Total Quantity', 'Quantity']], ['Destination', ['Destination']], ['Grade', ['Grade']], ['Pack_Type', ['Pack Type']],
  ['Segment', ['Segment']], ['Loader', ['Actual Loader', 'Sequence Loader']], ['Packer', ['Actual Packer', 'Sequence Packer']],
  ['Yard_TAT', ['Yard TAT']], ['Plant_TAT', ['Plant TAT']], ['Total_TAT', ['Total TAT']], ['Trip_Mode', ['Trip Mode']], ['Backhaul', ['Backhaul']]];
const PMR_COLS = PMR_FIELDS.map(f => f[0]).concat(['First_Seen', 'Updated_At']);
const PMR_DATE = ['Delivery_At', 'Ready_Queue_At', 'YardIn', 'YardOut', 'GateIn', 'TareWeight_At', 'LoadingIn', 'LoadingOut', 'GrossWeight_At', 'GateOut', 'PGI_At'];
function pmrDate_(v) {
  if (v instanceof Date) return isNaN(v) ? '' : v;
  const s = str_(v); if (!s || /^-+$/.test(s)) return '';
  const m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[3], m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  const m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  return m2 ? new Date(+m2[1], m2[2] - 1, +m2[3], +(m2[4] || 0), +(m2[5] || 0), +(m2[6] || 0)) : '';
}
/** 2-D values of a PMR file (its own header row anywhere) → records keyed by Trip ID */
function pmrParse_(v) {
  const out = []; let head = null;
  (v || []).forEach(r => {
    const cells = r.map(x => str_(x));
    if (cells.indexOf('Trip ID') >= 0 && cells.indexOf('Vehicle Number') >= 0) { head = cells; return; }
    if (!head) return;
    const o = {};
    PMR_FIELDS.forEach(([k, hs]) => { const h = hs.find(x => head.indexOf(x) >= 0); o[k] = h ? r[head.indexOf(h)] : ''; });
    o.Trip_ID = str_(o.Trip_ID).replace(/\.0+$/, ''); o.Truck_No = normTruck_(o.Truck_No); o.Delivery_No = portalDI_(o.Delivery_No);
    if (!/^\d{5,}$/.test(o.Trip_ID) || !o.Truck_No) return;
    PMR_DATE.forEach(k => o[k] = pmrDate_(o[k]));
    ['Net_Weight', 'Qty'].forEach(k => o[k] = num_(o[k]));
    ['Destination', 'Grade', 'Pack_Type', 'Segment', 'Loader', 'Packer', 'Yard_TAT', 'Plant_TAT', 'Total_TAT', 'Trip_Mode', 'Backhaul'].forEach(k => o[k] = /^-+$/.test(str_(o[k])) ? '' : str_(o[k]));
    out.push(o);
  });
  return out;
}
function pmrHistTab_() {
  const ss = ss_('Ops'); let sh = ss.getSheetByName(PMR_HIST);
  if (!sh) { sh = ss.insertSheet(PMR_HIST); sh.getRange(1, 1, 1, PMR_COLS.length).setValues([PMR_COLS]).setFontWeight('bold'); sh.setFrozenRows(1); }
  if (!ss.getSheetByName(PMR_PASTE)) { const p = ss.insertSheet(PMR_PASTE); p.getRange('A1').setNote('Paste the whole UTCL PMR file here (click A1 → paste). Every 7-day file can be pasted over the old one — PMR_History keeps every trip.'); }
  return sh;
}
/** merge records into PMR_History (one row per Trip ID; a later copy fills / updates the times) */
function pmrMerge_(recs) {
  if (!recs.length) return { added: 0, updated: 0, total: null };
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const sh = pmrHistTab_(), head = headOf_(sh);
    const miss = PMR_COLS.filter(c => head.indexOf(c) < 0); if (miss.length) { sh.getRange(1, head.filter(String).length + 1, 1, miss.length).setValues([miss]); }
    const H = headOf_(sh), n = sh.getLastRow() - 1, cur = n > 0 ? sh.getRange(2, 1, n, H.length).getValues() : [];
    const at = {}; cur.forEach((r, i) => at[str_(r[H.indexOf('Trip_ID')]).replace(/\.0+$/, '')] = i);
    const now = new Date(); let added = 0, updated = 0;
    recs.forEach(o => {
      let i = at[o.Trip_ID];
      if (i === undefined) { const row = H.map(c => c === 'First_Seen' ? now : ''); cur.push(row); i = at[o.Trip_ID] = cur.length - 1; added++; }
      const row = cur[i]; let ch = false;
      PMR_FIELDS.forEach(([k]) => { const c = H.indexOf(k), v = o[k]; if (c < 0 || v === '' || v === null || v === undefined) return;
        const a = row[c] instanceof Date ? row[c].getTime() : str_(row[c]), b = v instanceof Date ? v.getTime() : str_(v);
        if (a !== b) { row[c] = v; ch = true; } });
      if (ch) { row[H.indexOf('Updated_At')] = now; if (row[H.indexOf('First_Seen')] !== now) updated++; }
    });
    if (added || updated) {
      if (cur.length) {
        const ti = H.indexOf('Trip_ID'), tc = H.indexOf('Truck_No'), di = H.indexOf('Delivery_No');
        [ti, tc, di].forEach(c => { if (c >= 0) sh.getRange(2, c + 1, Math.max(cur.length, 1), 1).setNumberFormat('@'); });
        sh.getRange(2, 1, cur.length, H.length).setValues(cur.map(r => r.map((v, c) => (c === ti || c === di) ? str_(v) : v)));
      }
      bust_('masters');
    }
    return { added: added, updated: updated - 0, total: cur.length };
  } finally { lock.releaseLock(); }
}
/** the paste tab changed since last time → merge it (called by the dashboard; cheap when nothing changed) */
function pmrSync_() {
  const sh = ss_('Ops').getSheetByName(PMR_PASTE); if (!sh || sh.getLastRow() < 2) { pmrHistTab_(); return { added: 0, updated: 0 }; }
  const v = sh.getDataRange().getValues();
  const print = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(v)));
  const P = PropertiesService.getScriptProperties(); if (P.getProperty('PMR_PRINT') === print) return { added: 0, updated: 0, same: true };
  const r = pmrMerge_(pmrParse_(v)); P.setProperty('PMR_PRINT', print); return r;
}
/** run from the editor once, or put on a time trigger (every 6 hours) so a paste is kept even if nobody opens the dashboard */
function pmrAuto() { Logger.log(JSON.stringify(pmrSync_())); }
function pmrCan_(u) { return u.level === 'Level 1' || rightsOf_(u, 'DASH-02').length > 0 || rightsOf_(u, 'DASH-03').length > 0 || dashAccess_(u) !== ''; }
/** Dashboard › Loading › Upload PMR file — the page reads the Excel and sends its rows */
function pmrUpload_(u, req) {
  if (!pmrCan_(u)) throw err_('Only HO / operations heads can add the PMR file', 'DENIED');
  const v = req.rows; if (!Array.isArray(v) || v.length < 2) throw err_('The file looks empty');
  if (v.length > 5000) throw err_('File too big — upload the 7-day PMR report');
  const recs = pmrParse_(v.map(r => (r || []).map(x => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x) ? pmrDate_(x.replace('T', ' ')) : x)));
  if (!recs.length) throw err_('No trips found — is this the UTCL PMR report (columns Trip ID, Vehicle Number, YardIn…)?');
  const r = pmrMerge_(recs);
  audit_(u, 'DASH', 'PMR UPLOAD', '', recs.length + ' trips in file · ' + r.added + ' new · ' + r.updated + ' updated', req.device);
  return Object.assign({ ok: true, inFile: recs.length }, r);
}
/** history rows for the dashboard: trips whose yard-in (or PGI) falls in a..b */
function pmrRows_(a, b) {
  const sh = ss_('Ops').getSheetByName(PMR_HIST); if (!sh || sh.getLastRow() < 2) return { cols: PMR_COLS, rows: [], first: '', last: '', n: 0 };
  const T = readTable_(sh), f = v => v instanceof Date ? Utilities.formatDate(v, TZ, "yyyy-MM-dd'T'HH:mm") : (v === undefined ? '' : v);
  const cols = PMR_FIELDS.map(x => x[0]); let first = '', last = '';
  const rows = [];
  T.forEach(r => { const k = f(r.YardIn || r.GateIn || r.PGI_At); if (!k) return; const d = k.slice(0, 10);
    if (!first || k < first) first = k; if (!last || k > last) last = k;
    if (d >= a && d <= b) rows.push(cols.map(c => c === 'Trip_ID' || c === 'Delivery_No' ? str_(r[c]).replace(/\.0+$/, '') : f(r[c]))); });
  return { cols: cols, rows: rows, first: first, last: last, n: T.length };
}

/* ---------------------------------------------------------------- VEHICLE COMPLIANCE (Truck_Master)
 * Everyone logged in can view. Only Level 1 can change. Vehicle Number and Registering Authority
 * (registration station) can never be changed from the app. Every change goes to Compliance_Log.
 * ------------------------------------------------------------------------------------------------ */
const COMP_DOCS = [   // [key, Truck_Master date column, status column, photo column, label]
  ['fit', 'Fitness Valid Up To', 'Fitness_Status', 'Fitness_Photo_URL', 'Fitness'],
  ['tax', 'Tax Valid Up To', 'Tax_Status', 'Tax_Photo_URL', 'Road tax'],
  ['ins', 'Insurance Valid Up To', 'Insurance_Status', 'Insurance_Photo_URL', 'Insurance'],
  ['puc', 'PUCC Valid Up To', 'PUCC_Status', 'PUCC_Photo_URL', 'PUCC'],
  ['np', 'National Permit Valid Up To', 'Permit_Status', 'Permit_Photo_URL', 'National permit'],
];
const COMP_EDIT = {   // field → kind (what a Level 1 user may change)
  'Registration Date': 'date', 'Fitness Valid Up To': 'date', 'Tax Valid Up To': 'date', 'Insurance Valid Up To': 'date', 'PUCC Valid Up To': 'date', 'National Permit Valid Up To': 'date',
  'Hypothecated': ['YES', 'NO'], 'Vehicle Status': ['Active', 'Inactive'], 'Cargo Type': ['BULK', 'BAG'], 'Ownership': ['OWN', 'MARKET'],
  'Truck Brand': 'text', 'Body Type': 'text', 'Vehicle Class': 'text', 'Fuel Type': 'text', 'Emission Norm': 'text', 'Chassis No': 'code', 'Engine No': 'code',
  'Tyres': 'num', 'Capacity (Tons)': 'num',
  'RC_Photo_URL': 'photo', 'Fitness_Photo_URL': 'photo', 'Tax_Photo_URL': 'photo', 'Insurance_Photo_URL': 'photo', 'PUCC_Photo_URL': 'photo', 'Permit_Photo_URL': 'photo',
};
const COMP_NEW_COLS = ['Chassis No', 'Engine No', 'Permit_Status', 'RC_Photo_URL', 'Fitness_Photo_URL', 'Tax_Photo_URL', 'Insurance_Photo_URL', 'PUCC_Photo_URL', 'Permit_Photo_URL', 'Compliance_Updated_At', 'Compliance_Updated_By'];
function compDate_(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  const s = str_(v); if (!s || /^(NA|N\/A|-+|NIL|NONE|LTT|LIFETIME)$/i.test(s)) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/); if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  const d = new Date(s); return isNaN(d) ? null : d;
}
function compNA_(v) { return /^(NA|N\/A|-+|NIL|NONE|LTT|LIFETIME)$/i.test(str_(v)); }
function compStatus_(v) { if (compNA_(v)) return 'NA'; const d = compDate_(v); if (!d) return ''; const t = new Date(); t.setHours(0, 0, 0, 0); return d >= t ? 'VALID' : 'EXPIRED'; }
/** Recompute the status columns, age and overall Compliance Status of one row (object of the row). */
function compDerive_(o) {
  const p = {};
  COMP_DOCS.forEach(([k, col, st]) => { p[st] = compStatus_(o[col]); });
  const rd = compDate_(o['Registration Date']); p['Vehicle Age (Yrs)'] = rd ? round_((Date.now() - rd) / (365.25 * 864e5), 1) : '';
  const bad = COMP_DOCS.filter(([k, col, st]) => p[st] === 'EXPIRED').map(d => d[4]);
  const cur = str_(o['Compliance Status']);
  if (!/^Archived/i.test(cur)) p['Compliance Status'] = (str_(o['Vehicle Status']) === 'Inactive' ? 'Inactive' : 'Active') + (bad.length ? ' - Non Compliant' : ' - Compliant');
  return p;
}
function compRow_(r) {
  const out = {}, iso = d => d ? Utilities.formatDate(d, TZ, 'yyyy-MM-dd') : '';
  ['Vehicle Number', 'Compliance Status', 'Registering Authority', 'Vehicle Class', 'Fuel Type', 'Emission Norm', 'Hypothecated', 'Vehicle Status', 'Truck Brand', 'Tyres', 'Capacity (Tons)', 'Cargo Type', 'Body Type', 'Ownership', 'Operational_Status', 'Current_Driver', 'Chassis No', 'Engine No', 'RC_Photo_URL', 'Compliance_Updated_At', 'Compliance_Updated_By']
    .forEach(k => { const v = r[k]; out[k] = v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm') : (v === undefined ? '' : v); });
  out.no = normTruck_(r['Vehicle Number']); out.cap = capNum_(r['Capacity (Tons)']);
  const rd = compDate_(r['Registration Date']); out['Registration Date'] = iso(rd);
  out.age = rd ? round_((Date.now() - rd) / (365.25 * 864e5), 1) : '';
  out.docs = COMP_DOCS.map(([k, col, st, ph, label]) => ({ k: k, col: col, photoCol: ph, label: label, date: iso(compDate_(r[col])), na: compNA_(r[col]), raw: r[col] instanceof Date ? '' : str_(r[col]), photo: str_(r[ph]) }));
  return out;
}
function compList_(u) {
  return { ok: true, canEdit: u.level === 'Level 1', today: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'),
    rows: readTable_(mtab_('Truck_Master')).filter(r => str_(r['Vehicle Number'])).map(compRow_) };
}
function compUpdate_(u, req) {
  if (u.level !== 'Level 1') throw err_('Only Level 1 (MD / Directors / HO) can change vehicle documents', 'DENIED');
  const truck = normTruck_(req.truck), changes = req.changes || {};
  const keys = Object.keys(changes);
  if (!truck || !keys.length) throw err_('Nothing to save');
  keys.forEach(k => { if (!COMP_EDIT[k]) throw err_(k === 'Registering Authority' || k === 'Vehicle Number' ? k + ' cannot be changed from the app' : 'Field not allowed: ' + k); });
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const sh = mtab_('Truck_Master');
    let head = headOf_(sh); const miss = COMP_NEW_COLS.filter(c => head.indexOf(c) < 0);
    if (miss.length) { sh.getRange(1, head.filter(String).length + 1, 1, miss.length).setValues([miss]); head = headOf_(sh); }
    const f = findRow_(sh, 'Vehicle Number', truck) || (() => { const all = readTable_(sh), r = all.find(x => normTruck_(x['Vehicle Number']) === truck); return r ? { row: r._row, head: head, obj: r } : null; })();
    if (!f) throw err_('Truck ' + truck + ' not found in Truck_Master');
    const o = Object.assign({}, f.obj), patch = {}, log = [];
    keys.forEach(k => {
      const kind = COMP_EDIT[k]; let v = changes[k];
      if (kind === 'date') {
        if (v === 'NA') v = 'NA';
        else if (v === '' || v === null) v = '';
        else { const d = compDate_(v); if (!d) throw err_(k + ': enter a valid date');
          if (d.getFullYear() < 1990 || d.getFullYear() > new Date().getFullYear() + 20) throw err_(k + ': date looks wrong (' + Utilities.formatDate(d, TZ, 'dd-MM-yyyy') + ')');
          if (k === 'Registration Date' && d > new Date()) throw err_('Registration date cannot be in the future');
          const rd = compDate_(changes['Registration Date'] || o['Registration Date']);
          if (k !== 'Registration Date' && rd && d < rd) throw err_(k + ' cannot be before the registration date');
          v = d; }
      } else if (Array.isArray(kind)) { v = str_(v).toUpperCase() === 'INACTIVE' ? 'Inactive' : str_(v).toUpperCase() === 'ACTIVE' ? 'Active' : str_(v).toUpperCase(); if (kind.map(x => x.toUpperCase()).indexOf(str_(v).toUpperCase()) < 0) throw err_(k + ': choose ' + kind.join(' / ')); }
      else if (kind === 'num') { v = num_(v); if (v === '' || v < 0 || v > 100) throw err_(k + ': enter a number'); }
      else if (kind === 'code') { v = str_(v).toUpperCase().replace(/\s+/g, ''); if (v && !/^[A-Z0-9\-\/]{5,25}$/.test(v)) throw err_(k + ': only letters and digits (5–25)'); }
      else if (kind === 'photo') { v = str_(v); if (v && !/^https:\/\//.test(v)) throw err_('Photo not uploaded'); }
      else v = str_(v).slice(0, 80);
      const old = o[k] instanceof Date ? Utilities.formatDate(o[k], TZ, 'dd-MM-yyyy') : str_(o[k]);
      const neu = v instanceof Date ? Utilities.formatDate(v, TZ, 'dd-MM-yyyy') : str_(v);
      if (old === neu) return;
      patch[k] = v; o[k] = v; log.push([k, old, neu]);
    });
    if (!log.length) return { ok: true, record: compRow_(o), changed: 0 };
    Object.assign(patch, compDerive_(o), { Compliance_Updated_At: new Date(), Compliance_Updated_By: u.name });
    Object.assign(o, patch);
    writePatch_(sh, f.row, head, patch);
    const lg = master_().getSheetByName('Compliance_Log') || (ensureTab_(master_(), 'Compliance_Log', ['At', 'Truck_No', 'Field', 'Old_Value', 'New_Value', 'Photo_URL', 'By', 'Mobile']), master_().getSheetByName('Compliance_Log'));
    log.forEach(([k, a, b]) => lg.appendRow([new Date(), truck, k, a, b, /Photo/.test(k) ? b : str_(req.photo), u.name, u.mobile]));
    audit_(u, 'COMPLIANCE', 'EDIT', truck, log.map(x => x[0] + ': ' + x[1] + ' → ' + x[2]).join(' | '), req.device);
    bust_('masters');
    return { ok: true, record: compRow_(o), changed: log.length };
  } finally { lock.releaseLock(); }
}

/* ---------------------------------------------------------------- ONE-TIME SETUP (run from the editor) */
function setupCore() {
  const ss = master_(); ss.setSpreadsheetTimeZone(TZ);
  const log = [];
  log.push(setupThisDb_().map(x => x.tab + ' +' + x.added).join(', '));

  // Checklist seed
  const cl = mtab_('Handover_Checklist');
  if (cl.getLastRow() < 2) CHECKLIST_SEED.forEach(c => appendObj_(cl, Object.assign({ Check_Type: c.Item_Group === 'Tyres' ? 'Tyre' : 'OK-Damaged-Missing', Photo_If_Damaged: 'Yes', Status: 'Active' }, c)));

  // New columns on existing master tabs
  [['Users', ['Photo_URL']], ['Truck_Master', ['Current_Handover_ID']],
   ['Driver_Master', ['Photo_URL', 'Bhatta_Per_Day', 'On_Duty_Since']], ['Parties', ['Credit_Days']]].forEach(([t, cols]) => {
    const sh = mtab_(t), head = headOf_(sh), miss = cols.filter(c => head.indexOf(c) < 0);
    if (miss.length) { sh.getRange(1, head.filter(String).length + 1, 1, miss.length).setValues([miss]); log.push(t + ' +' + miss.join('/')); }
  });

  // Settings keys
  if (!str_(settingFresh_('Token_Secret'))) setSetting_('Token_Secret', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  [['Second_Quote_Above', 5000], ['Attendance_Selfie', 'Yes'], ['Tyre_Expected_Life_New', 100000], ['Tyre_Expected_Life_Retread', 60000],
   ['Session_Days', 30], ['Photo_Folder_ID', '']].forEach(([k, v]) => { if (!findRow_(mtab_('Settings'), 'Key', k)) setSetting_(k, v); });

  // Access matrix: rename OPS-04, adjust rights, add new modules
  const am = mtab_('Access_Matrix'), head = headOf_(am);
  const L1 = head.find(h => h.indexOf('Level 1') === 0);
  const setRow = (code, tile, name, hindi, r) => {
    const f = findRow_(am, 'Module_Code', code), obj = { Module_Code: code, Tile: tile, Module: name, 'Module (Hindi)': hindi };
    obj[L1] = r[0]; obj['Ops_Head'] = r[1]; obj['R&M_Head'] = r[2]; obj['Fin_Head'] = r[3]; obj['Loader'] = r[4];
    if (f) writePatch_(am, f.row, f.head, obj); else appendObj_(am, obj);
  };
  setRow('OPS-04', 'Operations', 'Vehicle Handover', 'गाड़ी हैंडओवर', ['E,A', 'E,A', 'V', 'V', 'E']);
  setRow('OPS-05', 'Operations', 'Expense Approval (Non-Truck)', 'खर्च अनुमोदन (अन्य)', ['E,A', 'E,A', 'V', 'V,P', 'E']);
  setRow('RM-03', 'Repair & Maintenance', 'Expense Approval (Truck)', 'खर्च अनुमोदन (गाड़ी)', ['E,A', 'V', 'E,A', 'V,P', '-']);
  setRow('RM-04', 'Repair & Maintenance', 'Depot R&M Material Indent', 'डिपो मटेरियल इंडेंट', ['E,A', 'V', 'E,A', 'V,P', '-']);
  setRow('RM-06', 'Repair & Maintenance', 'Tyre Management', 'टायर मैनेजमेंट', ['E,A', 'V', 'E', 'V', '-']);
  setRow('RM-07', 'Repair & Maintenance', 'Depot Material Receipt', 'डिपो मटेरियल रसीद', ['E,A', 'V', 'E', 'V', '-']);
  setRow('FIN-01', 'Finance', 'Driver Advance', 'ड्राइवर एडवांस', ['E,A', 'V', 'V', 'E,A,P', '-']);
  setRow('FIN-03', 'Finance', 'Driver Ledger & Settlement', 'ड्राइवर खाता', ['E,A', 'V', '-', 'E,A,P', '-']);
  setRow('FIN-04', 'Finance', 'Diesel Audit', 'डीजल ऑडिट', ['E,A', 'V', 'V', 'E', '-']);
  setRow('ATT-01', 'General', 'Attendance', 'हाज़िरी', ['E', 'E', 'E', 'E', 'E']);
  setRow('APR-01', 'General', 'Approvals', 'अप्रूवल', ['E,A', 'E,A', 'E,A', 'E,A,P', 'E']);

  // Lists for the new screens
  const L = mtab_('Lists'), lh = headOf_(L);
  const add = {
    Handover_Type: ['ISSUE', 'RETURN'], Diesel_Gauge: ['Full', '3/4', '1/2', '1/4', 'Reserve'],
    Working_Condition: ['Good', 'Minor issues', 'Not roadworthy'],
    Handover_Reason: ['New assignment', 'Planned leave', 'Unplanned absent', 'Left job', 'Shift change', 'Truck to workshop', 'Other'],
    Item_Status: ['OK', 'Damaged', 'Missing', 'N.A.'], Tyre_Condition: ['Good', 'Worn', 'Damaged', 'Missing'],
    Tyre_Event: ['Purchase', 'Fit', 'Remove', 'Rotate', 'Puncture Repair', 'Retread Sent', 'Retread Received', 'Inspection', 'Scrap'],
    Tyre_Status: ['In Store', 'Fitted', 'Under Repair', 'Sent for Retread', 'Scrapped'],
    Shortage_Reason: ['Torn bags', 'Spillage', 'Weighbridge difference', 'Theft suspected', 'Other'],
    Punch_Type: ['IN', 'OUT'], Ledger_Type: LEDGER_TYPES, Grade_Type: ['OPC', 'PPC'],
  };
  let col = lh.filter(String).length;
  Object.keys(add).forEach(k => {
    if (lh.indexOf(k) >= 0) return;
    col++; L.getRange(1, col, 1, 1).setValue(k);
    add[k].forEach((v, i) => L.getRange(i + 2, col, 1, 1).setValue(v));
  });

  photoFolder_('SETUP');
  refreshCaches();
  log.push('Setup complete');
  Logger.log(log.join('\n'));
  return log;
}

function selfTestCore() {
  const out = ['Users ' + users_().length + ' (codes set ' + users_().filter(u => u.entryCode).length + ')',
    'Modules ' + Object.keys(matrix_().modules).length, 'Token secret ' + (str_(setting_('Token_Secret')) ? 'OK' : 'MISSING'),
    'Ops_DB ' + str_(setting_('Ops_DB_ID')).slice(0, 8) + '…  RM_DB ' + str_(setting_('RM_DB_ID')).slice(0, 8) + '…  Finance_DB ' + str_(setting_('Finance_DB_ID')).slice(0, 8) + '…'];
  Logger.log(out.join('\n')); return out;
}


/* ================================================================ CLEAN NAMES (ADM-03)
 * One driver / destination written many ways (TRIMBKESWAR · TRAMBAKESHWAR, "MEHAMOOD KHAN" · "Mahmood Khan")
 * splits every report. cleanScan finds the look-alike groups across ALL sheets; a person picks the right name;
 * cleanMerge then (1) keeps one master row and stores the other spellings in its Other_Spellings, so every
 * future entry and portal sync turns into the right name by itself, and (2) rewrites the old records.
 * Raw portal pastes (Portal_Loading, Daily Paste) are read but never changed.
 * ================================================================================================ */
const CLEAN = {
  dest: { master: 'Destinations', name: 'Destination', cols: ['Destination'], style: s => String(s).replace(/\s+/g, ' ').trim().toUpperCase() },
  driver: { master: 'Driver_Master', name: 'Driver Name', cols: ['Driver_Name', 'Replacement_Driver'], style: s => titleName_(s) },
};
const CLEAN_READONLY = ['Portal_Loading', 'Daily Paste'];
function cleanCan_(u, r) { if (!(can_(u, 'ADM-03', r) || u.level === 'Level 1')) throw err_('No access to Clean names', 'DENIED'); }
/** every sheet + column that holds this kind of name */
function cleanTargets_(kind) {
  const C = CLEAN[kind], out = [];
  Object.keys(SCHEMAS).forEach(tab => {
    const sc = SCHEMAS[tab], cols = sc.cols.filter(c => C.cols.indexOf(c) >= 0); if (!cols.length) return;
    let sh = null; try { sh = ss_(sc.db).getSheetByName(tab); } catch (e) { } if (!sh || sh.getLastRow() < 2) return;
    const head = headOf_(sh);
    cols.forEach(c => { const i = head.indexOf(c); if (i >= 0) out.push({ db: sc.db, tab: tab, col: c, sh: sh, ci: i, ro: CLEAN_READONLY.indexOf(tab) >= 0 }); });
  });
  if (kind === 'driver') { const sh = mtab_('Truck_Master'), i = headOf_(sh).indexOf('Current_Driver'); if (i >= 0 && sh.getLastRow() > 1) out.push({ db: 'Master', tab: 'Truck_Master', col: 'Current_Driver', sh: sh, ci: i }); }
  return out;
}
/** sound-alike key: Trimbakeshwar = Trambkeswar, Mohsin = Mohshin, Mahmood = Mehamood */
function skel_(s) {
  let k = String(s || '').toUpperCase().replace(/_[\d-]+.*$/, '').replace(/[^A-Z]/g, '');
  k = k.replace(/PH/g, 'F').replace(/SH/g, 'S').replace(/W/g, 'V').replace(/Z/g, 'J').replace(/Q/g, 'K').replace(/CK/g, 'K').replace(/Y/g, 'I');
  return k.charAt(0) + k.slice(1).replace(/[AEIOU]/g, '').replace(/(.)\1+/g, '$1');
}
function lev_(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = []; for (let i = 0; i <= a.length; i++) { d[i] = [i]; for (let j = 1; j <= b.length; j++) d[i][j] = i ? Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : j; }
  return d[a.length][b.length];
}
function cleanScan_(u, req) {
  cleanCan_(u, 'V');
  const out = {};
  ['dest', 'driver'].forEach(kind => {
    const C = CLEAN[kind], names = {};       // exact text → { n, where }
    const add = (v, where, ro) => { v = String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim(); if (!v || v.length < 2) return; const o = names[v] = names[v] || { n: 0, where: {}, portal: 0 }; if (ro) o.portal++; else o.n++; o.where[where] = 1; };
    cleanTargets_(kind).forEach(t => t.sh.getRange(2, t.ci + 1, t.sh.getLastRow() - 1, 1).getValues().forEach(r => add(r[0], t.tab, t.ro)));
    const M = readTable_(mtab_(C.master)).filter(r => str_(r[C.name]) && !/^Merged/i.test(str_(r['Status'])));
    const mk = {}; M.forEach(r => { [r[C.name]].concat(str_(r['Other_Spellings']).split(',')).forEach(x => { if (key_(x)) mk[key_(x)] = r; }); add(r[C.name], 'Master', false); names[str_(r[C.name]).replace(/\s+/g, ' ')].n--; });
    const list = Object.keys(names).map(nm => ({ name: nm, n: Math.max(0, names[nm].n), portal: names[nm].portal, where: Object.keys(names[nm].where), key: key_(nm), sk: skel_(nm), m: mk[key_(nm)] || null }));
    // union-find: same letters / same master row / sound-alike / one letter off
    const par = list.map((x, i) => i), f = i => par[i] === i ? i : (par[i] = f(par[i])), un = (a, b) => { par[f(a)] = f(b); };
    const byKey = {}, bySk = {};
    list.forEach((x, i) => { if (byKey[x.key] !== undefined) un(i, byKey[x.key]); else byKey[x.key] = i; if (x.m) { const mi = '#' + x.m[C.name]; if (byKey[mi] !== undefined) un(i, byKey[mi]); else byKey[mi] = i; }
      if (x.sk.length >= 4) { if (bySk[x.sk] !== undefined) un(i, bySk[x.sk]); else bySk[x.sk] = i; } });
    const sks = Object.keys(bySk);
    for (let a = 0; a < sks.length; a++) for (let b = a + 1; b < sks.length; b++) { const p = sks[a], q = sks[b]; if (Math.min(p.length, q.length) >= 6 && p.charAt(0) === q.charAt(0) && lev_(p, q) <= 1) un(bySk[p], bySk[q]); }
    const grp = {}; list.forEach((x, i) => (grp[f(i)] = grp[f(i)] || []).push(x));
    const groups = Object.values(grp).filter(g => g.length > 1).map(g => {
      g.sort((a, b) => (b.m ? 1 : 0) - (a.m ? 1 : 0) || b.n - a.n);
      const masterNames = Array.from(new Set(g.filter(x => x.m).map(x => str_(x.m[C.name]))));
      // destinations: the master name (it matches the UTCL portal); drivers: the name used most (a master name wins a tie)
      const used = nm => g.filter(x => x.name === nm || (x.m && str_(x.m[C.name]) === nm)).reduce((s2, x) => s2 + x.n, 0);
      const top = g.slice().sort((a, b) => b.n - a.n || (b.m ? 1 : 0) - (a.m ? 1 : 0))[0];
      const mBest = masterNames.length ? masterNames.sort((a, b) => used(b) - used(a))[0] : '';
      const own = nm => g.filter(x => x.name === nm).reduce((s2, x) => s2 + x.n, 0);
      const best = !mBest ? C.style(top.name) : kind === 'dest' ? mBest : (masterNames.find(nm => key_(nm) === top.key) || (top.n >= 3 && top.n > own(mBest) ? C.style(top.name) : mBest));
      const mob = x => kind === 'driver' && x.m ? normMobile_(x.m['Mobile No.']) : '';
      const bestMob = (g.find(x => x.m && str_(x.m[C.name]) === best) || {}).m; const bm = bestMob ? normMobile_(bestMob['Mobile No.']) : '';
      const sameLetters = new Set(g.map(x => x.key)).size === 1;
      return { suggest: best, sameLetters: sameLetters, records: g.reduce((s, x) => s + x.n, 0),
        members: g.map(x => ({ name: x.name, n: x.n, portal: x.portal, master: !!x.m && str_(x.m[C.name]) === x.name, mobile: mob(x), where: x.where.slice(0, 6),
          tick: !(bm && mob(x) && mob(x) !== bm) })),
        warn: kind === 'driver' && new Set(g.map(mob).filter(Boolean)).size > 1 ? 'Different mobile numbers — may be two different people' : '' };
    }).filter(g => !(g.members.length === 2 && g.members.every(m => m.name === g.suggest)))
      .sort((a, b) => (b.sameLetters ? 1 : 0) - (a.sameLetters ? 1 : 0) || b.records - a.records);
    out[kind] = { groups: groups, names: list.filter(x => x.n || x.portal).map(x => ({ name: x.name, n: x.n })).sort((a, b) => b.n - a.n).slice(0, 1500) };
  });
  return { ok: true, dest: out.dest, driver: out.driver, canEdit: can_(u, 'ADM-03', 'E') || u.level === 'Level 1' };
}
/** req: { kind, groups: [{ to: 'TRAMBAKESHWAR', from: ['TRIMBKESWAR', 'Trimbakeshwar', ...] }] } */
function cleanMerge_(u, req) {
  cleanCan_(u, 'E');
  const C = CLEAN[req.kind]; if (!C) throw err_('kind must be dest or driver');
  const groups = (req.groups || []).map(g => ({ to: C.style(g.to), from: (g.from || []).map(x => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean) })).filter(g => g.to && g.from.length);
  if (!groups.length) throw err_('Nothing to merge');
  const lock = LockService.getScriptLock(); lock.waitLock(28000);
  try {
    // ---- 1. masters: one row per real name, other spellings remembered
    const sh = mtab_(C.master), v = sh.getDataRange().getValues(), head = v[0].map(String);
    ['Other_Spellings', 'Status', 'Remarks'].forEach(c => { if (head.indexOf(c) < 0) { sh.getRange(1, head.length + 1).setValue(c); head.push(c); v.forEach((r, i) => { if (i) r.push(''); }); v[0].push(c); } });
    const ni = head.indexOf(C.name), ai = head.indexOf('Other_Spellings'), si = head.indexOf('Status'), ri = head.indexOf('Remarks'), mi = head.indexOf('Mobile No.');
    const live = i => !/^Merged/i.test(str_(v[i][si]));
    const map = {};            // key of a wrong spelling → right name
    let masterChanged = 0;
    groups.forEach(g => {
      const keys = new Set(g.from.concat(g.to).map(key_));
      let ti = -1; for (let i = 1; i < v.length; i++) if (live(i) && key_(v[i][ni]) === key_(g.to)) { ti = i; break; }
      const others = []; for (let i = 1; i < v.length; i++) if (i !== ti && live(i) && (keys.has(key_(v[i][ni])) || str_(v[i][ai]).split(',').some(x => keys.has(key_(x))))) others.push(i);
      if (ti < 0 && others.length) { ti = others.shift(); }
      if (ti < 0) { const r = head.map(() => ''); r[ni] = g.to; if (si >= 0) r[si] = 'Active'; if (ri >= 0) r[ri] = 'Added by Clean names · ' + u.name; v.push(r); ti = v.length - 1; }
      const alts = str_(v[ti][ai]).split(',').map(x => x.trim()).filter(Boolean);
      const addAlt = x => { x = String(x).trim(); if (x && key_(x) !== key_(g.to) && !alts.some(a => key_(a) === key_(x))) alts.push(x); };
      if (str_(v[ti][ni]) !== g.to) addAlt(v[ti][ni]);
      v[ti][ni] = g.to;
      g.from.forEach(addAlt);
      others.forEach(i => { addAlt(v[i][ni]); str_(v[i][ai]).split(',').forEach(addAlt);
        if (mi >= 0 && !str_(v[ti][mi]) && str_(v[i][mi])) v[ti][mi] = v[i][mi];
        v[i][si] = 'Merged'; if (ri >= 0) v[i][ri] = 'Merged into ' + g.to + ' · ' + u.name + ' · ' + Utilities.formatDate(new Date(), TZ, 'dd-MMM-yyyy'); });
      v[ti][ai] = alts.join(', ');
      masterChanged += 1 + others.length;
      g.from.concat(alts).forEach(x => { if (key_(x)) map[key_(x)] = g.to; }); map[key_(g.to)] = g.to;
    });
    sh.getRange(1, 1, v.length, head.length).setValues(v.map(r => head.map((_, c) => r[c] === undefined ? '' : r[c])));
    // ---- 2. old records: every sheet, every column with this kind of name
    const changed = {};
    cleanTargets_(req.kind).filter(t => !t.ro).forEach(t => {
      const rg = t.sh.getRange(2, t.ci + 1, t.sh.getLastRow() - 1, 1), col = rg.getValues(); let n = 0;
      col.forEach(r => { const s0 = str_(r[0]), to = s0 && map[key_(s0)]; if (to && s0 !== to) { r[0] = to; n++; } });
      if (n) { rg.setValues(col); changed[t.tab + (t.col !== C.cols[0] ? ' · ' + t.col : '')] = (changed[t.tab] || 0) + n; }
    });
    const total = Object.keys(changed).reduce((s, k) => s + changed[k], 0);
    audit_(u, 'ADM-03', 'MERGE ' + req.kind.toUpperCase(), '', groups.map(g => g.from.filter(x => x !== g.to).join(' / ') + ' → ' + g.to).join(' | ').slice(0, 4000) + ' · ' + total + ' records', req.device);
    bust_('masters'); bust_('cleancount');
    return { ok: true, groups: groups.length, records: total, where: changed, master: masterChanged };
  } finally { lock.releaseLock(); }
}


/* ================================================================ ATTENDANCE REGISTER (name × date, P / A)
 * One tab per month in JNP_Admin_DB: "Attendance Nov 2026" (1 → 30 Nov). A new tab starts by itself on the 1st; old months stay.
 *  Staff  : P = punched IN that day before 12 noon; L = punched IN after 12 noon (late); A = no punch (filled after midnight).
 *  Drivers: only those with at least one loading in the month. P = on duty (loading day + days between loadings); A = not on duty.
 * Anything else typed in a cell by HO (LV = leave, H = holiday, WO = week off, HD = half day…) is kept, never overwritten.
 * Rebuilt every night by a timer (run setupAttendanceRegister once) and whenever HO opens the Register screen.
 * ================================================================================================ */
function attRegisterBuild_(label) {
  const cy = label ? cycleByLabel_(label) : cycleOf_(new Date()), today = ymd_(new Date()), days = dayList_(cy.from, cy.to);
  // one tab per month in JNP_Admin_DB — a new one starts by itself every cycle, old months stay as they are
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], md = x => Number(x.slice(8)) + ' ' + MON[Number(x.slice(5, 7)) - 1];
  const name = 'Attendance ' + MON[Number(cy.label.slice(5)) - 1] + ' ' + cy.label.slice(0, 4) + (cy.from.slice(8) === '01' ? '' : ' (' + md(cy.from) + ' - ' + md(cy.to) + ')');
  let ss; try { ss = ss_('Adm'); } catch (e) { ss = ss_('Master'); }
  let sh = ss.getSheetByName(name); if (!sh) sh = ss.insertSheet(name);
  const old = {}; if (sh.getLastRow() > 1) { const v = sh.getDataRange().getValues(), h = v[0].map(x => x instanceof Date ? ymd_(x) : String(x));
    for (let i = 1; i < v.length; i++) { const k = v[i][0] + '|' + v[i][3] + '|' + v[i][1]; days.forEach(d => { const j = h.indexOf(d); if (j >= 0) { const c = str_(v[i][j]); if (c && c !== 'P' && c !== 'A' && c !== 'L') old[k + '|' + d] = c; } }); } }
  // staff: first punch IN of the day → P, or L if after Settings › Attendance_Late_After (default 12:00 noon)
  const late = (str_(setting_('Attendance_Late_After')) || '12:00').split(':').map(Number), lateMin = late[0] * 60 + (late[1] || 0);
  const punched = {}, detail = {};
  readTable_(tab_('Attendance')).forEach(r => { const d = r.Date instanceof Date ? ymd_(r.Date) : str_(r.Date).slice(0, 10); if (d < cy.from || d > cy.to) return;
    const k = normMobile_(r.Mobile) + '|' + d, t = r.Punch_Time && typeof r.Punch_Time.getTime === 'function' ? r.Punch_Time : null, hm = t ? Utilities.formatDate(t, TZ, 'HH:mm') : '';
    const o = detail[k] = detail[k] || { name: str_(r.User_Name), date: d, ins: [] };
    if (String(r.Punch_Type).toUpperCase() === 'IN') { o.ins.push(hm);
      if (!o.inAt || hm < o.inAt) { o.inAt = hm; o.addr = str_(r.Address); o.map = str_(r.Map_Link); o.selfie = str_(r.Selfie_URL); o.lat = r.Latitude; o.lng = r.Longitude; o.acc = r.Accuracy_m; } }
    else { o.outAt = hm; o.hours = r.Hours_Worked; o.outAddr = str_(r.Address); o.outMap = str_(r.Map_Link); }
    const mins = hm ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)) : 0;
    if (String(r.Punch_Type).toUpperCase() === 'IN') punched[k] = (punched[k] === 'P' || (hm && mins < lateMin)) ? 'P' : 'L'; });
  // the app's attendance started on the first punch ever recorded — days before that are left blank, not A
  let first = str_(setting_('Attendance_Start_Date')).slice(0, 10);
  if (!first) readTable_(tab_('Attendance')).forEach(r => { const d = r.Date instanceof Date ? ymd_(r.Date) : str_(r.Date).slice(0, 10); if (d && (!first || d < first)) first = d; });
  const cell = (k, d, isP, isDrv) => old[k + '|' + d] || (isP ? (isP === 'L' ? 'L' : 'P') : d < today && (isDrv || (first && d >= first)) ? 'A' : '');
  const rows = [];
  users_().filter(x => x.status === 'Active').sort((a, b) => a.name < b.name ? -1 : 1).forEach(x => { const k = 'Staff|' + x.mobile + '|' + x.name;
    rows.push(['Staff', x.name, x.role, x.mobile].concat(days.map(d => cell(k, d, punched[x.mobile + '|' + d])))); });
  const pres = driverPresence_(), dm = {};
  readTable_(mtab_('Driver_Master')).forEach(r => { if (str_(r['Driver Name']) && !/^Merged/i.test(str_(r['Status']))) dm[key_(r['Driver Name'])] = r; });
  const dk = Object.keys(pres).filter(k => days.some(d => pres[k].trips[d]));     // only drivers who did at least one trip in this month
  dk.map(k => ({ k: k, name: dm[k] ? str_(dm[k]['Driver Name']) : pres[k].name, truck: dm[k] ? str_(dm[k]['Current_Truck']) : '', mob: dm[k] ? normMobile_(dm[k]['Mobile No.']) : '' }))
    .sort((a, b) => a.name < b.name ? -1 : 1).forEach(x => { const k = 'Driver|' + x.mob + '|' + x.name, p = (pres[x.k] || { days: {} }).days;
      rows.push(['Driver', x.name, x.truck, x.mob].concat(days.map(d => cell(k, d, p[d], true)))); });
  rows.forEach(r => { const c = r.slice(4); r.push(c.filter(v => v === 'P').length, c.filter(v => v === 'L').length, c.filter(v => v === 'A').length, c.filter(v => v && ['P', 'L', 'A'].indexOf(v) < 0).length); });
  const head = ['Group', 'Name', 'Role / Truck', 'Mobile'].concat(days, ['P', 'L (late)', 'A', 'Other']);
  sh.clearContents();
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  sh.getRange(1, 5, 1, days.length).setNumberFormat('@');
  if (rows.length) { sh.getRange(2, 4, rows.length, 1).setNumberFormat('@'); sh.getRange(2, 1, rows.length, head.length).setValues(rows); }
  sh.setFrozenRows(1); sh.setFrozenColumns(2);
  return { label: cy.label, from: cy.from, to: cy.to, days: days, rows: rows, today: today, sheet: name, detail: detail };
}
function attRegister_(u, req) {
  if (!attViewer_(u)) throw err_('Only the CEO / Directors can see the attendance register', 'DENIED');
  const r = attRegisterBuild_(req.cycle || '');
  return { ok: true, label: r.label, sheet: r.sheet, from: r.from, to: r.to, today: r.today, days: r.days,
    rows: r.rows.map(x => ({ group: x[0], name: x[1], role: x[2], mobile: x[3], cells: x.slice(4, 4 + r.days.length), p: x[4 + r.days.length], l: x[5 + r.days.length], a: x[6 + r.days.length], other: x[7 + r.days.length] })),
    detail: r.detail };
}
/** timer: every night just after 12 — marks yesterday's A; on the 1st also closes the month that just ended */
function attNightly() {
  const y = new Date(Date.now() - 6 * 36e5);       // 00:15 → still counts as yesterday's cycle
  attRegisterBuild_(cycleOf_(y).label);
  if (cycleOf_(new Date()).label !== cycleOf_(y).label) attRegisterBuild_(cycleOf_(new Date()).label);
}
function setupAttendanceRegister() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'attNightly').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('attNightly').timeBased().everyDays(1).atHour(0).nearMinute(15).create();
  attNightly();
  Logger.log('Attendance register is ON — rebuilt every night after 12. Tab: Att ' + cycleOf_(new Date()).label);
}


/* ---------------------------------------------------------------- PTR-01 PARTNER DASHBOARD
 * A partner (Users › Role = Partner, his truck numbers in "Vehicles") logs in with mobile + entry code and sees ONLY his
 * trucks: operations (trips, volume, TAT, diesel, status now) and financials (revenue, per litre, per trip).
 * Same database; the extract is filtered HERE on the server — the phone never receives another truck's row.
 * Freight per trip = UTCL portal freight (final, else billed), else loader rate × MT; × Partner_Share_% when set.
 * Customer names, rates, driver phones and bank details are never sent.
 * ------------------------------------------------------------------------------------------------ */
/** today's diesel rate: latest row in DB_Master › Fuel_Rates (else Settings › Diesel_Rate) */
function curDieselRate_() {
  try { const sh = master_().getSheetByName('Fuel_Rates'); if (sh) { let best = null; readTable_(sh).forEach(r => { if (/DEF/i.test(str_(r.Fuel)) || !(num_(r.Rate_Per_Ltr) > 0) || /Inactive/i.test(str_(r.Status))) return;
    const t = new Date(String(r.Effective_From instanceof Date ? r.Effective_From.toISOString() : r.Effective_From).replace(' ', 'T')).getTime() || 0; if (t <= Date.now() && (!best || t >= best.t)) best = { t: t, rate: num_(r.Rate_Per_Ltr) }; }); if (best) return best.rate; } } catch (e) { }
  return Number(setting_('Diesel_Rate')) || '';
}
function partnerDash_(u, req) {
  let p = u;
  const partners = partners_().filter(x => x.status === 'Active');
  if (!isPartner_(u)) {
    if (u.level !== 'Level 1' && !can_(u, 'PTR-01', 'V')) throw err_('No access to the Partner Dashboard', 'DENIED');
    p = partners.find(x => x.mobile === normMobile_(req.partner)) || partners[0];
    if (!p) return { ok: true, empty: true, partners: [], note: 'No partner yet — add one below in “Manage partners”.' };
  }
  const mine = {}; (p.vehicles || []).forEach(v => mine[normTruck_(v)] = 1);
  try { readTable_(mtab_('Truck_Master')).forEach(r => { if (/archiv/i.test(str_(r['Vehicle Status']))) delete mine[normTruck_(r['Vehicle Number'])]; }); } catch (e) { }   // 26 Nov: archived trucks drop out of partner view too
  if (!Object.keys(mine).length) throw err_('No vehicles linked to ' + p.name + ' yet — HO adds them in Partner Dashboard › Manage partners');
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.to) ? req.to : ymd_(new Date());
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.from) ? req.from : ymd_(new Date(Date.now() - 29 * 864e5));
  const isD = v => !!v && typeof v === 'object' && typeof v.getTime === 'function';
  const asD = v => { if (isD(v)) return isNaN(v) ? null : v; const m = String(v || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?|^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})(?:[ T,]+(\d{1,2}):(\d{2}))?/);
    if (!m) return null; return m[1] ? new Date(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : new Date(+m[8], m[7] - 1, +m[6], +(m[9] || 0), +(m[10] || 0)); };
  const ts = v => { const d = asD(v); return d ? Utilities.formatDate(d, TZ, "yyyy-MM-dd'T'HH:mm") : ''; };
  const day = v => ts(v).slice(0, 10), inR = v => { const d = day(v); return d >= from && d <= to; };
  // market-truck owners see OUR rate minus the management fee per MT (the fee itself is never shown)
  const feeRaw = String(p.fee === undefined ? '' : p.fee).replace(/[^\d.]/g, ''), fee = feeRaw !== '' ? Number(feeRaw) : (Number(setting_('Partner_Fee_Per_MT')) || 30);
  const trucks = readTable_(mtab_('Truck_Master')).filter(r => mine[normTruck_(r['Vehicle Number'])]).map(r => ({
    no: normTruck_(r['Vehicle Number']), cap: capNum_(r['Capacity (Tons)']), cargo: str_(r['Cargo Type']).toUpperCase() || 'BAG' }));
  Object.keys(mine).forEach(n => { if (!trucks.some(t => t.no === n)) trucks.push({ no: n, cap: '', cargo: '' }); });
  const capOf = {}; trucks.forEach(t => capOf[t.no] = t.cap);
  const dests = {}; try { readTable_(mtab_('Destinations')).forEach(r => { if (str_(r['Destination'])) dests[key_(r['Destination'])] = { km: Number(r['Distance_KM (one way)']) || '', tat: Number(r['Target_TAT_Hrs']) || '' }; }); } catch (e) { }
  const tripsBy = {}, open = {};
  try { readTable_(tab_('Trips')).forEach(t => { const n = normTruck_(t.Truck_No); if (!mine[n] || !t.Trip_ID) return;
    tripsBy[str_(t.LR_No).toUpperCase() + '|' + n] = t;
    if (t.Stage !== 'DONE' && (!open[n] || (asD(t.Order_At) || 0) > (asD(open[n].Order_At) || 0))) open[n] = t; }); } catch (e) { }
  const off = {}, downtime = {};
  try { readTable_(tab_('Breakdowns')).forEach(b => { const n = normTruck_(b.Truck_No); if (!mine[n]) return;
    const a = asD(b.Created_At), z = asD(b.Back_On_Road_At);
    if (!z && str_(b.Breakdown_Status) !== 'Closed') off[n] = { since: ts(a), why: str_(b.Off_Road_Type) || 'Breakdown', loc: str_(b.Location) };
    const lo = Math.max(+(a || 0), +new Date(from + 'T00:00:00')), hi = Math.min(+(z || new Date()), +new Date(to + 'T23:59:59'));
    if (a && hi > lo) downtime[n] = (downtime[n] || 0) + (hi - lo) / 36e5; }); } catch (e) { }
  const extra = {}; try { if (str_(setting_('Admin_DB_ID'))) readTable_(admTab_('Extra_Diesel')).forEach(x => { const n = normTruck_(x.Truck_No); if (mine[n] && inR(x.Diesel_Date || x.Created_At)) extra[n] = (extra[n] || 0) + (num_(x.Litres) || 0); }); } catch (e) { }
  // 23 Nov: trips = UTCL portal DISPATCH details (PGI date, quantity, freight) — the same figures as our own dashboard.
  // The Loader entry of the same LR adds driver and diesel. Orders not on the portal yet are listed apart, not counted.
  const okF = v => { const x = num_(v); return x > 0 && x <= 500000 ? x : 0; };
  const defAdv = Number(setting_('Partner_Default_Advance')) || 1960;      // 26 Nov: trips with no advance recorded show ₹1,960 (marked "estimated")
  const loaderBy = {}, loaderList = [];
  readTable_(tab_('Loader_Entries')).forEach(l => { const n = normTruck_(l.Truck_No); if (!mine[n] || !l.LR_No) return; loaderBy[normCode_(l.LR_No) + '|' + n] = l; loaderList.push(l); });
  const disp = {};
  portalRead_('dispatch').forEach(r => {
    const n = normTruck_(r['Truck No']); if (!mine[n]) return;
    const lr = portalLR_(r['LR No']); if (!lr) return;
    const k = lr + '|' + n, pgi = portalDate_(r['PGI Date'], false);
    const o = disp[k] || (disp[k] = { lr: lr, truck: n, qty: 0, pgi: null, dest: '', epod: false, epodAt: null, dis: {} });
    const di = portalDI_(r['DI No']); if (di && o.dis[di]) return; if (di) o.dis[di] = 1;   // the same DI pasted twice counts once
    o.qty += num_(r['Quantity']) || 0; if (pgi && (!o.pgi || pgi < o.pgi)) o.pgi = pgi;
    o.dest = o.dest || str_(r['Destination']); if (/^Y/i.test(str_(r['EPOD Status']))) { o.epod = true; o.epodAt = portalDate_(r['EPOD Date'], false) || o.epodAt; }
  });
  const frBy = {};
  portalRead_('followup').forEach(f => { const n = normTruck_(f['Truck No']), lr = portalLR_(f['LR No']); if (!mine[n] || !lr) return;
    const k = lr + '|' + n, di = portalDI_(f['DI No']), o = frBy[k] || (frBy[k] = { fr: 0, dis: {}, epod: false });
    if (di && o.dis[di]) return; if (di) o.dis[di] = 1;
    o.fr += okF(f['Final Freight']) || okF(f['Freight Amount']); if (/^Y/i.test(str_(f['EPOD']))) o.epod = true; });
  const rows = [], seen = {};
  Object.keys(disp).forEach(k => {
    const x = disp[k]; if (!x.pgi || !inR(x.pgi)) return;
    seen[k] = 1;
    const l = loaderBy[k] || {}, n = x.truck, f = frBy[k] || {};
    const mt = Math.round(x.qty * 100) / 100 || num_(l.Actual_Qty_MT) || capOf[n] || 0;
    const rate = num_(l.Rate) > 0 && num_(l.Rate) <= 20000 ? num_(l.Rate) : 0, fr = f.fr || okF(l.Final_Freight) || okF(l.Freight_Amount), rev = fr || (rate * mt);
    const dest = String(l.Destination || x.dest || '').replace(/_[0-9][0-9A-Z-]*$/i, '');
    const t = tripsBy[x.lr + '|' + n] || tripsBy[str_(l.LR_No).toUpperCase() + '|' + n] || {}, d = dests[key_(dest)] || {};
    const o = asD(t.Order_At) || asD(l.Created_At) || x.pgi, ld = x.pgi, un = asD(t.Unloaded_At) || (x.epod ? x.epodAt : null), rt = asD(t.Returned_At);
    rows.push({ lr: x.lr, at: ts(x.pgi), truck: n, driver: titleName_(str_(l.Driver_Name)), dest: dest,
      km: d.km || '', target: d.tat || '', mt: mt, mtActual: x.qty > 0, diesel: num_(l.Diesel_Ltr) || 0, dRate: num_(l.Diesel_Rate) || '', startKm: num_(l.Start_KM) || '',
      rev: rev > 0 ? Math.max(0, Math.round(rev - fee * mt)) : 0, revOk: !!fr, epod: x.epod || !!f.epod || /^Y/i.test(str_(l.EPOD_Status)),
      adv: num_(l.Trip_Advance) > 0 ? num_(l.Trip_Advance) : num_(l.Adv_Standard) > 0 ? num_(l.Adv_Standard) : defAdv, advEst: !(num_(l.Trip_Advance) > 0),
      stage: str_(t.Stage) || '', loadedAt: ts(ld), unloadedAt: ts(un), returnedAt: ts(rt),
      tripHrs: o && rt && rt > o ? Math.round((rt - o) / 36e5 * 10) / 10 : '', transitHrs: ld && un && un > ld ? Math.round((un - ld) / 36e5 * 10) / 10 : '' });
  });
  // 26 Nov: R&M spent on the partner's trucks — debited to the partner, so they see each item
  const rm = [], rmIn = v => inR(v);
  const pushRm = (d, n, type, what, vendor, amt, ref) => { amt = Math.round(num_(amt) || 0); if (amt > 0 && mine[n] && rmIn(d)) rm.push({ at: ts(d), truck: n, type: type, what: str_(what), vendor: str_(vendor), amount: amt, ref: str_(ref) }); };
  try { readTable_(tab_('Truck_Expenses')).forEach(r => { if (/Approved|Paid/.test(str_(r.Status))) pushRm(r.Created_At, normTruck_(r.Truck_No), 'Repair / expense', [r.Expense_Head, r.Description].filter(Boolean).join(' · '), r.Vendor, r.Amount, r.Record_ID); }); } catch (e) { }
  try { readTable_(tab_('Maintenance_Records')).forEach(r => pushRm(r.Created_At, normTruck_(r.Truck_No), 'Maintenance', [r.Record_Type, r.Fault_Code].filter(Boolean).join(' · '), r.Vendor, r.Total_Cost, r.Record_ID)); } catch (e) { }
  try { readTable_(tab_('Tyre_Events')).forEach(r => pushRm(r.Created_At, normTruck_(r.Truck_No), 'Tyre', [r.Event_Type, r.Position, r.Reason].filter(Boolean).join(' · '), r.Vendor, r.Cost, r.Record_ID)); } catch (e) { }
  try { reimbRegister_(); if (str_(setting_('Admin_DB_ID'))) { const sh = ss_('Adm').getSheetByName('Reimbursements'); if (sh) readTable_(sh).forEach(r => { if (r.Category === 'R&M' && /Approved|Paid/.test(str_(r.Status))) pushRm(r.Expense_Date || r.Created_At, normTruck_(r.Truck_No), 'Repair (paid by staff)', r.Sub_Type + (r.Description ? ' · ' + r.Description : ''), r.Vendor, r.Amount, r.Record_ID); }); } } catch (e) { }
  rm.sort((a, b) => a.at < b.at ? -1 : 1);
  // orders given in these dates that the portal does not show yet
  const pending = [];
  loaderList.forEach(l => { const n = normTruck_(l.Truck_No), k = normCode_(l.LR_No) + '|' + n; if (disp[k]) return;
    const at = asD(l.Trip_Date) || asD(l.Created_At); if (!at || !inR(at)) return;
    pending.push({ lr: str_(l.LR_No), at: ts(asD(l.Created_At) || at), truck: n, dest: String(l.Destination || '').replace(/_[0-9][0-9A-Z-]*$/i, ''), mt: capOf[n] || '' }); });
  rows.sort((a, b) => a.at < b.at ? -1 : 1);
  const NAMES = { WAIT_LOADER: 'Order given – waiting for loader', AT_LOADING: 'At loading point', LOADED: 'Loaded – to destination', UNLOADING: 'At destination – waiting to unload', UNLOAD_START: 'Unloading', RETURNING: 'Returning to depot' };
  const status = trucks.map(t => { const o = off[t.no], tr = open[t.no];
    return o ? { no: t.no, st: 'OFF', label: 'Off road · ' + o.why, since: o.since, where: o.loc }
      : tr ? { no: t.no, st: tr.Stage, label: NAMES[tr.Stage] || tr.Stage, since: ts(tr.Stage_At || tr.Order_At), where: str_(tr.Location) || str_(tr.Destination), lr: str_(tr.LR_No) }
      : { no: t.no, st: 'WAIT_ORDER', label: 'At depot – waiting for order', since: '', where: 'Depot' }; });
  audit_(u, 'PTR-01', 'VIEW', '', p.name + ' · ' + from + ' to ' + to + ' · ' + rows.length + ' trips', req.device);
  return { ok: true, partner: { name: p.name, mobile: isPartner_(u) ? '' : p.mobile }, partners: isPartner_(u) ? [] : partners.map(x => ({ name: x.name, mobile: x.mobile, n: x.vehicles.length })),
    from: from, to: to, trucks: trucks, status: status, trips: rows, pending: pending, rm: rm, defAdv: defAdv, extraDiesel: extra, downtime: downtime, dieselRate: curDieselRate_(), generated: now_(),
    basis: 'Figures are as per UTCL dispatch details (PGI date). The final amount may change after deductions and GPS records.' };
}
