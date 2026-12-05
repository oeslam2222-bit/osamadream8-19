import { describe, expect, it } from 'vitest';
import {
  calculateDistanceMeters,
  canManageLocationLock,
  GEOFENCE_RADIUS_METERS,
  verifyVisitLocation,
} from '../services/geoVerificationService';
import {
  DEFAULT_CLOUDINARY_CONFIG,
  extractGoogleDriveFileId,
  normalizeCloudinaryConfig,
  optimizeImageUrl,
} from '../services/cloudinaryService';

describe('Geo verification & customer location pinning', () => {
  it('marks visit as verified when rep GPS is within geofence and accurate', () => {
    const res = verifyVisitLocation({
      repGps: {
        latitude: 30.04442,
        longitude: 31.23571,
        accuracy: 18,
        timestamp: new Date().toISOString(),
      },
      customer: {
        id: 'cust-1',
        latitude: 30.04445,
        longitude: 31.23575,
      },
      repVisits: [],
      repId: 'rep-1',
    });

    expect(res.status).toBe('verified');
    expect(res.requiresLivePhoto).toBe(false);
    expect(res.requiresSupervisorReview).toBe(false);
    expect(res.distanceMeters).toBeLessThanOrEqual(GEOFENCE_RADIUS_METERS);
  });

  it('requires live camera photo and supervisor review when rep is outside 200m range', () => {
    const res = verifyVisitLocation({
      repGps: {
        latitude: 30.05442,
        longitude: 31.24571,
        accuracy: 20,
        timestamp: new Date().toISOString(),
      },
      customer: {
        id: 'cust-1',
        latitude: 30.04442,
        longitude: 31.23571,
      },
      repVisits: [],
      repId: 'rep-1',
    });

    expect(res.status).toBe('outside_range');
    expect(res.requiresLivePhoto).toBe(true);
    expect(res.requiresSupervisorReview).toBe(true);
    expect((res.distanceMeters ?? 0)).toBeGreaterThan(GEOFENCE_RADIUS_METERS);
  });

  it('flags suspected spoof on zero-accuracy reading or impossible travel speed', () => {
    const zeroAcc = verifyVisitLocation({
      repGps: {
        latitude: 30.04442,
        longitude: 31.23571,
        accuracy: 0,
        timestamp: new Date().toISOString(),
      },
      customer: { id: 'cust-1', latitude: 30.04442, longitude: 31.23571 },
    });
    expect(zeroAcc.status).toBe('suspected_spoof');
    expect(zeroAcc.requiresLivePhoto).toBe(true);

    const fiveMinsAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const teleport = verifyVisitLocation({
      repGps: {
        latitude: 31.20009,
        longitude: 29.91874,
        accuracy: 15,
        timestamp: new Date().toISOString(),
      },
      customer: { id: 'cust-2', latitude: 31.20009, longitude: 29.91874 },
      repId: 'rep-1',
      repVisits: [
        {
          id: 'v-prev',
          customerId: 'cust-1',
          customerName: 'عميل سابق',
          date: fiveMinsAgo.slice(0, 10),
          repId: 'rep-1',
          type: 'دورية',
          outcome: 'متابعة فقط',
          location: {
            latitude: 30.04442,
            longitude: 31.23571,
            timestamp: fiveMinsAgo,
          },
        },
      ],
    });
    expect(teleport.status).toBe('suspected_spoof');
    expect(teleport.flags.some((f) => f.startsWith('impossible_speed_'))).toBe(true);
  });

  it('allows unpinned customer visits without blocking while reporting unpinned status', () => {
    const res = verifyVisitLocation({
      repGps: {
        latitude: 30.04442,
        longitude: 31.23571,
        accuracy: 25,
        timestamp: new Date().toISOString(),
      },
      customer: { id: 'cust-unpinned' },
    });

    expect(res.status).toBe('unpinned_customer');
    expect(res.requiresLivePhoto).toBe(false);
    expect(res.requiresSupervisorReview).toBe(false);
  });

  it('computes accurate Haversine distance and restricts lock management to supervisors/managers', () => {
    expect(calculateDistanceMeters(30.04442, 31.23571, 30.04442, 31.23571)).toBe(0);
    expect(canManageLocationLock('supervisor')).toBe(true);
    expect(canManageLocationLock('branch_manager')).toBe(true);
    expect(canManageLocationLock('sales_rep')).toBe(false);
  });
});

describe('Product & proof image optimization helpers', () => {
  it('normalizes partial Cloudinary config back to valid defaults', () => {
    const cfg = normalizeCloudinaryConfig({ cloudName: '', uploadPreset: '  ' });
    expect(cfg.cloudName).toBe(DEFAULT_CLOUDINARY_CONFIG.cloudName);
    expect(cfg.uploadPreset).toBe(DEFAULT_CLOUDINARY_CONFIG.uploadPreset);
  });

  it('extracts Google Drive IDs and builds fast compressed thumbnail URLs', () => {
    const id = extractGoogleDriveFileId('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view?usp=sharing');
    expect(id).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz12345');

    const optimized = optimizeImageUrl(
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view',
      480,
      false
    );
    expect(optimized).toBe('https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&sz=w480-h480');
  });

  it('rewrites Cloudinary upload transformations cleanly for mobile/data-saver sizes', () => {
    const url = 'https://res.cloudinary.com/drke4xlgb/image/upload/w_1200,q_90/v1700000/product_101.jpg';
    const normal = optimizeImageUrl(url, 550, false);
    const saver = optimizeImageUrl(url, 550, true);
    expect(normal).toBe('https://res.cloudinary.com/drke4xlgb/image/upload/w_550,c_limit,q_auto,f_auto/v1700000/product_101.jpg');
    expect(saver).toBe('https://res.cloudinary.com/drke4xlgb/image/upload/w_260,c_limit,q_auto,f_auto/v1700000/product_101.jpg');
  });
});
