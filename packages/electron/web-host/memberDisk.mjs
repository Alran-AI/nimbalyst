/**
 * Disk limit and sandbox user of one member.
 *
 * Every member gets its own unprivileged system uid (allocated once, recorded in
 * `<root>/sandbox-uids.json`) and its own ext4 image (`<root>/disks/<company>/<subject>.ext4`,
 * sparse, so it uses only what is written) mounted over `members/<company>/<subject>` with
 * nosuid,nodev. The image size is the member's disk limit: a full disk fails writes in that member's
 * sandbox only.
 *
 * A member directory that already holds data is copied into the new image; the original stays next
 * to it as `<subject>.pre-disk-<timestamp>` until someone removes it. Nothing is deleted here.
 *
 * Both need root (mount, chown). Without root, or with `sizeGb` 0, the disk limit is skipped and
 * the caller is told so.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, rmSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, chownSync, statSync, rmdirSync } from 'node:fs';
import path from 'node:path';

// Absolute paths: the web host may run with a PATH that lacks the sbin directories.
const BIN = {
  findmnt: '/usr/bin/findmnt', truncate: '/usr/bin/truncate', mkfs: '/usr/sbin/mkfs.ext4', mount: '/usr/bin/mount',
  umount: '/usr/bin/umount', cp: '/usr/bin/cp', chown: '/usr/bin/chown', sync: '/usr/bin/sync',
};

export function isMountPoint(dir) {
  try {
    execFileSync(BIN.findmnt, ['--mountpoint', dir, '-n'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The member's sandbox uid, allocated on first use. */
export function sandboxUid(root, key, base = 200000) {
  mkdirSync(root, { recursive: true, mode: 0o711 });
  const file = path.join(root, 'sandbox-uids.json');
  let map = {};
  try { map = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first member */ }
  if (Number.isInteger(map[key])) return map[key];
  const used = new Set(Object.values(map));
  let uid = base;
  while (used.has(uid)) uid += 1;
  map[key] = uid;
  writeFileSync(file, JSON.stringify(map, null, 2), { mode: 0o600 });
  return uid;
}

/** Give the member's files to its sandbox uid (only where they are not already). */
export function ownTree(dir, uid) {
  const st = statSync(dir);
  if (st.uid === uid) {
    // Top level already handed over; check one level down to catch a partial earlier run.
    const stale = readdirSync(dir).some((name) => {
      try { return statSync(path.join(dir, name)).uid !== uid; } catch { return false; }
    });
    if (!stale) return false;
  }
  execFileSync(BIN.chown, ['-R', '--no-dereference', `${uid}:${uid}`, dir]);
  return true;
}

/**
 * Make sure the member directory is the member's own size-limited disk.
 * @returns {{ limited: boolean, migrated?: string }}
 */
export function ensureMemberDisk({ root, companyId, subjectId, memberDir, sizeGb, uid, log = () => {} }) {
  if (!sizeGb || process.getuid?.() !== 0) return { limited: false };
  mkdirSync(memberDir, { recursive: true, mode: 0o700 });
  if (isMountPoint(memberDir)) return { limited: true };
  const diskDir = path.join(root, 'disks', companyId);
  mkdirSync(diskDir, { recursive: true, mode: 0o700 });
  const image = path.join(diskDir, `${subjectId}.ext4`);
  if (!existsSync(image)) {
    // Built under a temporary name, so a failed build never leaves an unformatted image behind.
    const building = `${image}.building`;
    rmSync(building, { force: true });
    execFileSync(BIN.truncate, ['-s', `${sizeGb}G`, building]);
    chmodSync(building, 0o600);
    execFileSync(BIN.mkfs, ['-q', '-F', '-m', '0', '-E', `root_owner=${uid}:${uid}`, '-L', 'alran-member', building]);
    renameSync(building, image);
    log(`[disk ${companyId}/${subjectId}] created ${sizeGb} GB image ${image}`);
  }
  const hasData = readdirSync(memberDir).length > 0;
  let migrated;
  if (hasData) {
    // Copy into the image through a staging mount, then keep the original beside it.
    const staging = path.join(diskDir, `.${subjectId}.staging`);
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    execFileSync(BIN.mount, ['-o', 'loop,nosuid,nodev', image, staging]);
    try {
      execFileSync(BIN.cp, ['-a', `${memberDir}/.`, `${staging}/`]);
      execFileSync(BIN.chown, ['-R', '--no-dereference', `${uid}:${uid}`, staging]);
      execFileSync(BIN.sync, ['-f', staging]);
    } finally {
      execFileSync(BIN.umount, [staging]);
      rmdirSync(staging);
    }
    migrated = `${memberDir}.pre-disk-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    renameSync(memberDir, migrated);
    mkdirSync(memberDir, { mode: 0o700 });
    log(`[disk ${companyId}/${subjectId}] copied existing data into the image; original kept at ${migrated}`);
  }
  execFileSync(BIN.mount, ['-o', 'loop,nosuid,nodev', image, memberDir]);
  chownSync(memberDir, uid, uid);
  return { limited: true, migrated };
}
