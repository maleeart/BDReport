import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { Jimp } from 'jimp';
import { db } from '@/lib/firebaseAdmin';
import { FieldValue } from 'firebase-admin/firestore';

export const dynamic = 'force-dynamic';

function getISOWeekString(date: Date): string {
  const target = new Date(date.valueOf());
  const dayNr = (date.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = target.valueOf();
  target.setMonth(0, 1);
  if (target.getDay() !== 4) {
    target.setMonth(0, 1 + ((4 - target.getDay() + 7) % 7));
  }
  const weekNum = 1 + Math.ceil((firstThursday - target.valueOf()) / 604800000);
  const year = new Date(firstThursday).getFullYear();
  return `${year}-W${String(weekNum).padStart(2, '0')}`;
}

function getPreviousISOWeekString(date: Date): string {
  const prevDate = new Date(date.getTime());
  prevDate.setDate(prevDate.getDate() - 7);
  return getISOWeekString(prevDate);
}

function getWeekRangeFromWeekStr(weekStr: string) {
  const [year, week] = weekStr.split('-W').map(Number);
  const simple = new Date(year, 0, 1 + (week - 1) * 7);
  const dayOfWeek = simple.getDay();
  const ISOweekStart = new Date(simple);
  if (dayOfWeek <= 4) {
    ISOweekStart.setDate(simple.getDate() - simple.getDay() + 1);
  } else {
    ISOweekStart.setDate(simple.getDate() + 8 - simple.getDay());
  }

  const monday = new Date(ISOweekStart);
  monday.setHours(-7, 0, 0, 0);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 7);
  sunday.setMilliseconds(-1);

  return { start: monday, end: sunday };
}

function formatThaiWeekRange(mondayDate: Date, sundayDate: Date): string {
  const thaiMonthsShort = [
    'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
  ];

  const displayMonday = new Date(mondayDate.getTime() + 7 * 60 * 60 * 1000);
  const displaySunday = new Date(sundayDate.getTime() + 7 * 60 * 60 * 1000);

  const startDay = displayMonday.getUTCDate();
  const startMonth = thaiMonthsShort[displayMonday.getUTCMonth()];
  const startYear = displayMonday.getUTCFullYear() + 543;

  const endDay = displaySunday.getUTCDate();
  const endMonth = thaiMonthsShort[displaySunday.getUTCMonth()];
  const endYear = displaySunday.getUTCFullYear() + 543;

  return `${startDay} ${startMonth} ${startYear} - ${endDay} ${endMonth} ${endYear}`;
}

async function replyBDReportSummary(
  req: NextRequest,
  replyToken: string,
  groupId: string,
  forcePrevWeek: boolean
) {
  const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!accessToken || !replyToken || !db) return;

  const host = req.headers.get('host') || 'bd-report.vercel.app';
  const bdIconUrl = host && !host.startsWith('localhost')
    ? `https://${host}/bdreport_logo.jpg`
    : 'https://bd-report.vercel.app/bdreport_logo.jpg';

  // Resolve group name
  let groupName = 'กลุ่ม LINE';
  try {
    const gDoc = await db.collection('line_groups').doc(groupId).get();
    if (gDoc.exists && gDoc.data()?.groupName) {
      groupName = gDoc.data()!.groupName;
    } else if (groupId.startsWith('C')) {
      const sumRes = await fetch(`https://api.line.me/v2/bot/group/${groupId}/summary`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (sumRes.ok) {
        const sumData = await sumRes.json();
        if (sumData.groupName) {
          groupName = sumData.groupName;
          await db.collection('line_groups').doc(groupId).set({ groupName }, { merge: true });
        }
      }
    }
  } catch (err) {
    console.error('Error resolving group name for BD reply:', err);
  }

  const now = new Date();
  const bangkokDate = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  let targetWeekStr = forcePrevWeek
    ? getPreviousISOWeekString(bangkokDate)
    : getISOWeekString(bangkokDate);
  let range = getWeekRangeFromWeekStr(targetWeekStr);

  let snap = await db.collection('line_reports')
    .where('createdAt', '>=', range.start)
    .where('createdAt', '<=', range.end)
    .get();
  let groupReports = snap.docs.map((d: any) => d.data()).filter((r: any) => r.groupId === groupId);

  // If current week has no reports yet for this group (e.g. Monday morning), fall back to previous week
  if (!forcePrevWeek && groupReports.length === 0) {
    const prevWeekStr = getPreviousISOWeekString(bangkokDate);
    const prevRange = getWeekRangeFromWeekStr(prevWeekStr);
    const prevSnap = await db.collection('line_reports')
      .where('createdAt', '>=', prevRange.start)
      .where('createdAt', '<=', prevRange.end)
      .get();
    const prevGroupReports = prevSnap.docs.map((d: any) => d.data()).filter((r: any) => r.groupId === groupId);
    if (prevGroupReports.length > 0) {
      targetWeekStr = prevWeekStr;
      range = prevRange;
      groupReports = prevGroupReports;
    }
  }

  const weekNum = targetWeekStr.split('-W')[1] || '';
  const displayWeekRange = formatThaiWeekRange(range.start, range.end);
  const downloadUrl = `https://${host}/api/download?week=${targetWeekStr}&groupId=${groupId}&openExternalBrowser=1`;
  const detailUrl = `https://${host}/?week=${targetWeekStr}&groupId=${groupId}&openExternalBrowser=1`;

  const flexMessage = {
    type: 'flex',
    altText: `📊 สรุปรายงานประจำสัปดาห์ที่ ${weekNum} (${groupName})`,
    sender: {
      name: 'BD Report',
      iconUrl: bdIconUrl,
    },
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#1E3A8A',
        paddingAll: '20px',
        contents: [
          {
            type: 'text',
            text: '📊 WEEKLY REPORT',
            color: '#FFFFFF',
            weight: 'bold',
            size: 'lg',
          },
          {
            type: 'text',
            text: groupName,
            color: '#FBBF24',
            size: 'sm',
            weight: 'bold',
            margin: 'xs',
          },
        ],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '20px',
        backgroundColor: '#F8FAFC',
        contents: [
          {
            type: 'text',
            text: 'สรุปรายงานการปฏิบัติงานประจำสัปดาห์',
            weight: 'bold',
            size: 'md',
            color: '#0F172A',
          },
          {
            type: 'text',
            text: `สัปดาห์ที่ ${weekNum} (${displayWeekRange})`,
            size: 'sm',
            color: '#64748B',
            margin: 'sm',
          },
          {
            type: 'text',
            text: `รายการในกลุ่ม: ${groupReports.length} รายการ`,
            size: 'xs',
            color: '#1E3A8A',
            weight: 'bold',
            margin: 'sm',
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '16px',
        backgroundColor: '#F1F5F9',
        spacing: 'sm',
        contents: [
          {
            type: 'box',
            layout: 'vertical',
            backgroundColor: '#FBBF24',
            cornerRadius: 'md',
            paddingAll: '10px',
            action: {
              type: 'uri',
              label: '📥 ดาวน์โหลดไฟล์ PPTX',
              uri: downloadUrl,
            },
            contents: [
              {
                type: 'text',
                text: '📥 ดาวน์โหลดไฟล์ PPTX',
                color: '#1E3A8A',
                align: 'center',
                weight: 'bold',
                size: 'sm',
              },
            ],
          },
          {
            type: 'button',
            style: 'secondary',
            height: 'sm',
            action: {
              type: 'uri',
              label: '🔍 ดูรายละเอียดเพิ่มเติม',
              uri: detailUrl,
            },
          },
        ],
      },
    },
  };

  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      replyToken,
      messages: [flexMessage],
    }),
  });
}

async function trackWriteAndCleanup(data: any) {
  if (!db) return;
  try {
    const docSizeBytes = Buffer.byteLength(JSON.stringify(data), 'utf8');
    const statsRef = db.collection('metadata').doc('db_stats');

    await statsRef.set({
      estimatedSizeBytes: FieldValue.increment(docSizeBytes)
    }, { merge: true });

    const statsDoc = await statsRef.get();
    const currentSize = statsDoc.data()?.estimatedSizeBytes || 0;

    if (currentSize > 1022361600) {
      console.log(`Database size (${currentSize} bytes) exceeds 950MB (within 50MB of 1GB limit). Triggering cleanup of the oldest reports...`);

      const oldestDocs = await db.collection('line_reports')
        .orderBy('createdAt', 'asc')
        .limit(150)
        .get();

      if (!oldestDocs.empty) {
        const batch = db.batch();
        let reclaimedBytes = 0;

        oldestDocs.docs.forEach((doc: any) => {
          batch.delete(doc.ref);
          reclaimedBytes += Buffer.byteLength(JSON.stringify(doc.data()), 'utf8');
        });

        await batch.commit();

        await statsRef.update({
          estimatedSizeBytes: FieldValue.increment(-reclaimedBytes)
        });
        console.log(`Cleanup complete. Reclaimed ${reclaimedBytes} bytes by deleting ${oldestDocs.size} oldest documents.`);
      }
    }
  } catch (err) {
    console.error('Error in database size tracking / cleanup:', err);
  }
}

async function cacheUserProfileInBackground(userId: string, groupId: string) {
  if (!db) return;
  try {
    const profileRef = db.collection('line_profiles').doc(userId);
    const profileDoc = await profileRef.get();
    const profileData = profileDoc.data();

    const isValidCache = profileDoc.exists &&
                         profileData &&
                         profileData.displayName &&
                         !profileData.displayName.startsWith('ผู้ใช้ LINE (');

    if (!isValidCache) {
      const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
      if (accessToken) {
        let url = `https://api.line.me/v2/bot/profile/${userId}`;
        if (groupId && groupId !== 'private' && groupId !== 'unknown') {
          url = `https://api.line.me/v2/bot/group/${groupId}/member/${userId}`;
        }

        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${accessToken}` }
        });

        if (res.ok) {
          const data = await res.json();
          if (data.displayName) {
            await profileRef.set({ displayName: data.displayName }, { merge: true });
            console.log(`Pre-cached display name for user ${userId}: ${data.displayName}`);
          }
        } else if (groupId && groupId !== 'private') {
          const fallbackRes = await fetch(`https://api.line.me/v2/bot/profile/${userId}`, {
            headers: { Authorization: `Bearer ${accessToken}` }
          });
          if (fallbackRes.ok) {
            const data = await fallbackRes.json();
            if (data.displayName) {
              await profileRef.set({ displayName: data.displayName }, { merge: true });
              console.log(`Pre-cached display name (fallback) for user ${userId}: ${data.displayName}`);
            }
          }
        }
      }
    }
  } catch (err) {
    console.error('Error pre-caching user profile:', err);
  }
}

function parseBDCommand(rawText: string): { isCommand: boolean; isBD: boolean; prevWeek: boolean } {
  const t = rawText.trim().toLowerCase().replace(/\s+/g, ' ');
  if (t === 'bd' || t === '/bd') {
    return { isCommand: true, isBD: true, prevWeek: false };
  }
  if (t === 'bd ก่อนหน้า' || t === '/bd ก่อนหน้า' || t === 'bd prev' || t === '/bd prev') {
    return { isCommand: true, isBD: true, prevWeek: true };
  }
  if (
    t === 'fm' ||
    t === '/fm' ||
    t === 'fm เช้า' ||
    t === '/fm เช้า' ||
    t === 'fm เย็น' ||
    t === '/fm เย็น' ||
    t === 'fm สรุป' ||
    t === 'groupid' ||
    t === '/groupid'
  ) {
    return { isCommand: true, isBD: false, prevWeek: false };
  }
  return { isCommand: false, isBD: false, prevWeek: false };
}

export async function POST(req: NextRequest) {
  try {
    const signature = req.headers.get('x-line-signature');
    if (!signature) {
      return NextResponse.json({ error: 'Missing signature' }, { status: 400 });
    }

    const bodyText = await req.text();
    const channelSecret = process.env.LINE_CHANNEL_SECRET;

    if (!channelSecret) {
      return NextResponse.json({ error: 'Channel secret not configured' }, { status: 500 });
    }

    const hash = crypto
      .createHmac('sha256', channelSecret)
      .update(bodyText)
      .digest('base64');

    if (hash !== signature) {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }

    const payload = JSON.parse(bodyText);
    const events = payload.events || [];

    for (const event of events) {
      if (event.type === 'message') {
        const userId = event.source?.userId || 'unknown';
        const groupId = event.source?.groupId || event.source?.roomId || 'private';
        const timestamp = event.timestamp;
        const message = event.message;

        if (message.type === 'text') {
          const cmd = parseBDCommand(String(message.text || ''));
          if (cmd.isCommand) {
            if (cmd.isBD && event.replyToken && groupId !== 'private') {
              await replyBDReportSummary(req, event.replyToken, groupId, cmd.prevWeek);
            }
            // Do not store bot commands in line_reports
            continue;
          }

          if (userId !== 'unknown') {
            cacheUserProfileInBackground(userId, groupId).catch(err => console.error('Cache profile error:', err));
          }

          const reportData = {
            userId,
            groupId,
            type: 'text',
            messageId: message.id,
            content: message.text,
            timestamp,
            createdAt: new Date(),
          };
          await db.collection('line_reports').add(reportData);
          await trackWriteAndCleanup(reportData);
        } else if (message.type === 'image') {
          if (userId !== 'unknown') {
            cacheUserProfileInBackground(userId, groupId).catch(err => console.error('Cache profile error:', err));
          }

          const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
          if (!accessToken) {
            console.error('Missing LINE_CHANNEL_ACCESS_TOKEN');
            continue;
          }

          const lineRes = await fetch(`https://api-data.line.me/v2/bot/message/${message.id}/content`, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });

          if (!lineRes.ok) {
            console.error(`Failed to fetch image from LINE: ${lineRes.statusText}`);
            continue;
          }

          const arrayBuffer = await lineRes.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);

          const image = await Jimp.read(buffer);

          if (image.width > 1000 || image.height > 1000) {
            if (image.width > image.height) {
              image.resize({ w: 1000 });
            } else {
              image.resize({ h: 1000 });
            }
          }

          const compressedBuffer = await image.getBuffer('image/jpeg', { quality: 75 });
          const base64Image = `data:image/jpeg;base64,${compressedBuffer.toString('base64')}`;

          const reportData = {
            userId,
            groupId,
            type: 'image',
            messageId: message.id,
            base64Image,
            timestamp,
            createdAt: new Date(),
          };
          await db.collection('line_reports').add(reportData);
          await trackWriteAndCleanup(reportData);
        }
      }
    }

    return NextResponse.json({ status: 'ok' });
  } catch (error: any) {
    console.error('Webhook error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
