import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { exiftool } from 'exiftool-vendored';

const app = express();
const PORT = process.env.PORT || 8080;
const API_KEY = process.env.METADATA_API_KEY || null;

const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

app.use(cors());
app.use(express.json());

app.get('/health', (req, res) => { res.json({ ok: true, service: 'vvt-exiftool-microservice' }); });

function requireAuth(req, res, next) {
  if (!API_KEY) return next();
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (token && token === API_KEY) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

const upload = multer({ dest: uploadsDir, limits: { fileSize: 2 * 1024 * 1024 * 1024 } });

app.post('/api/metadata', requireAuth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const filePath = req.file.path;
  const originalName = req.file.originalname;

  try {
    const hash = crypto.createHash('md5');
    await new Promise((resolve, reject) => {
      const s = fs.createReadStream(filePath);
      s.on('data', d => hash.update(d));
      s.on('end', resolve);
      s.on('error', reject);
    });
    const checksum = hash.digest('hex');
    const raw = await exiftool.read(filePath);
    const norm = normalize(raw, { checksum, file_name: originalName, file_size: req.file.size });
    res.json(norm);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: String(e.message || e) });
  } finally {
    fs.unlink(filePath, () => {});
  }
});

function normalize(raw, { checksum, file_name, file_size }) {
  function pad(n){ return String(n).padStart(2,'0'); }
  function normalizeDateLike(v){
    if (v == null) return undefined;
    if (typeof v === 'string') return v;
    if (typeof v === 'object'){
      // exiftool-vendored ExifDateTime shape
      const y=v.year, mo=v.month, d=v.day, h=v.hour||0, mi=v.minute||0, s=v.second||0, off=v.tzoffsetMinutes;
      if (y && mo && d){
        let iso = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(Math.floor(s))}`;
        if (typeof off === 'number'){
          const sign = off >= 0 ? '+' : '-';
          const a = Math.abs(off); const oh = Math.floor(a/60), om = a % 60;
          iso += `${sign}${pad(oh)}:${pad(om)}`;
        } else {
          iso += 'Z';
        }
        return iso;
      }
      if (v.toString && typeof v.toString === 'function') return String(v.toString());
    }
    return undefined;
  }
  const pick = (...keys) => { for (const k of keys) { if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') return raw[k]; } return undefined; };

  const gpsLat = pick('GPSLatitude', 'Composite:GPSLatitude', 'QuickTime:GPSCoordinates');
  const gpsLon = pick('GPSLongitude', 'Composite:GPSLongitude');
  const gpsAlt = pick('GPSAltitude', 'Composite:GPSAltitude');
  const gpsAltRef = pick('GPSAltitudeRef');
  const latDec = (typeof gpsLat === 'number') ? gpsLat : undefined;
  const lonDec = (typeof gpsLon === 'number') ? gpsLon : undefined;
  let gps_position = undefined;
  if (latDec !== undefined && lonDec !== undefined) gps_position = toDMS(latDec, true) + ', ' + toDMS(lonDec, false);
  else if (typeof pick('GPSPosition') === 'string') gps_position = pick('GPSPosition');

  const norm = {
    checksum,
    file_name,
    file_size,
    file_type: pick('FileType'),
    file_type_extension: pick('FileTypeExtension'),
    mime_type: pick('MIMEType', 'MIMEType'),
    major_brand: pick('MajorBrand'),
    minor_version: pick('MinorVersion'),
    CompatibleBrands: pick('CompatibleBrands'),
    media_data_size: pick('MediaDataSize'),
    media_data_offset: pick('MediaDataOffset'),
    time_scale: pick('TimeScale'),
    duration: pick('Duration','MediaDuration','TrackDuration'),
    preferred_rate: pick('PreferredRate'),
    preferred_volume: pick('PreferredVolume'),
    next_track_id: pick('NextTrackID'),
    image_width: pick('ImageWidth','SourceImageWidth','DisplayWidth'),
    image_height: pick('ImageHeight','SourceImageHeight','DisplayHeight'),
    rotation: pick('Rotation'),
    clean_aperture_dimensions: pick('CleanApertureDimensions'),
    production_aperture_dimensions: pick('ProductionApertureDimensions'),
    encoded_pixels_dimensions: pick('EncodedPixelsDimensions'),
    compressor_id: pick('CompressorID','CompressorName','CodecID'),
    codec: pick('CompressorName','CodecID'),
    video_frame_rate: pick('VideoFrameRate','VideoFrameRateNum'),
    bit_depth: pick('BitDepth'),
    gps_position,
    gps_latitude: latDec ?? gpsLat,
    gps_longitude: lonDec ?? gpsLon,
    gps_altitude: gpsAlt,
    gps_altitude_ref: gpsAltRef,
    make: pick('Make'),
    model: pick('Model'),
    software: pick('Software'),
    creation_date: normalizeDateLike(pick('CreateDate','MediaCreateDate','TrackCreateDate','CreationDate')),
    track_create_date: normalizeDateLike(pick('TrackCreateDate')),
    track_modify_date: normalizeDateLike(pick('TrackModifyDate')),
    media_create_date: normalizeDateLike(pick('MediaCreateDate')),
    media_modify_date: normalizeDateLike(pick('MediaModifyDate')),
    avg_bitrate: pick('AvgBitrate','AverageBitrate'),
    megapixels: pick('Megapixels')
  };
  return norm;
}
function toDMS(dec, isLat) {
  const dir = isLat ? (dec>=0?'N':'S') : (dec>=0?'E':'W');
  const abs = Math.abs(dec);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${deg} deg ${min}' ${sec.toFixed(2)}" ${dir}`;
}
app.listen(PORT, () => { console.log(`ExifTool microservice listening on http://localhost:${PORT}`); });
