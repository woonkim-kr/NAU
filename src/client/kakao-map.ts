import { isKoreanCoordinates, type Coordinates, type WelfareFacility } from '../shared/welfare.ts';

type LatLng = object;
type Bounds = { extend(position: LatLng): void };
type MapView = { setBounds(bounds: Bounds): void };
type Marker = { setMap(map: MapView | null): void };
type AddressMatch = { x: string; y: string; address_name: string };
type PlaceMatch = AddressMatch & { place_name: string; road_address_name: string };
type RegionMatch = { region_type: string; region_1depth_name: string; region_2depth_name: string };

export type Maps = {
  load(callback: () => void): void;
  LatLng: new (latitude: number, longitude: number) => LatLng;
  LatLngBounds: new () => Bounds;
  Map: new (container: HTMLElement, options: { center: LatLng; level: number }) => MapView;
  Marker: new (options: { map: MapView; position: LatLng; title: string; clickable: boolean; opacity?: number; zIndex?: number }) => Marker;
  event: {
    addListener(marker: Marker, event: 'click', callback: () => void): void;
    removeListener(marker: Marker, event: 'click', callback: () => void): void;
  };
  services: {
    Geocoder: new () => {
      addressSearch(address: string, callback: (results: AddressMatch[], status: string) => void): void;
      coord2RegionCode(lng: number, lat: number, callback: (results: RegionMatch[], status: string) => void): void;
    };
    Places: new () => { keywordSearch(keyword: string, callback: (results: PlaceMatch[], status: string) => void): void };
    Status: { OK: string };
  };
};

let sdk: Promise<Maps> | undefined;

export function loadKakaoMaps() {
  const key: string | undefined = import.meta.env.VITE_KAKAO_MAP_JS_KEY;
  if (!key?.trim()) return Promise.reject(new Error('Kakao Maps not configured'));
  sdk ??= new Promise<Maps>((resolve, reject) => {
    const script = document.createElement('script');
    const timeout = window.setTimeout(() => fail(), 8_000);
    function fail() {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Kakao Maps unavailable'));
    }
    script.async = true;
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?${new URLSearchParams({ appkey: key.trim(), autoload: 'false', libraries: 'services' })}`;
    script.onerror = fail;
    script.onload = () => {
      const maps = (window as Window & { kakao?: { maps: Maps } }).kakao?.maps;
      if (!maps) return fail();
      maps.load(() => {
        if (!maps.Map || !maps.services?.Geocoder || !maps.services.Places) return fail();
        window.clearTimeout(timeout);
        resolve(maps);
      });
    };
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    sdk = undefined;
    throw error;
  });
  return sdk;
}

export type LocationMatch = { name: string; address: string; coordinates: Coordinates };

function kakaoResults<Result>(maps: Maps, request: (receive: (results: Result[], status: string) => void) => void) {
  return new Promise<Result[]>((resolve) => {
    const timeout = setTimeout(() => resolve([]), 5_000);
    try {
      request((results, status) => {
        clearTimeout(timeout);
        resolve(status === maps.services.Status.OK && Array.isArray(results) ? results : []);
      });
    } catch {
      clearTimeout(timeout);
      resolve([]);
    }
  });
}

export async function findLocations(maps: Maps, mode: 'address' | 'place', query: string): Promise<LocationMatch[]> {
  const results = mode === 'address' ? await kakaoResults<AddressMatch>(maps, (receive) => new maps.services.Geocoder().addressSearch(query, receive)) :
    await kakaoResults<PlaceMatch>(maps, (receive) => new maps.services.Places().keywordSearch(query, receive));
  return results.flatMap((result) => {
    const lat = Number(result.y);
    const lng = Number(result.x);
    const address = ('road_address_name' in result && typeof result.road_address_name === 'string' && result.road_address_name) || result.address_name;
    const name = 'place_name' in result && typeof result.place_name === 'string' ? result.place_name : address;
    return isKoreanCoordinates(lat, lng) && typeof address === 'string' && typeof name === 'string' && name ?
      [{ name: name.slice(0, 140), address: address.slice(0, 200), coordinates: { lat, lng } }] : [];
  }).slice(0, 7);
}

export function reverseRegions(maps: Maps, { lat, lng }: Coordinates) {
  return kakaoResults<RegionMatch>(maps, (receive) => new maps.services.Geocoder().coord2RegionCode(lng, lat, receive));
}

export function facilityCoordinates(maps: Maps, facility: WelfareFacility): Promise<Coordinates | null> {
  const coordinates = facility.coordinates;
  if (coordinates && isKoreanCoordinates(coordinates.lat, coordinates.lng)) return Promise.resolve(coordinates);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 5_000);
    try {
      const geocoder = new maps.services.Geocoder();
      geocoder.addressSearch(facility.address, (results, status) => {
        clearTimeout(timeout);
        const top = results?.[0];
        const lat = Number(top?.y);
        const lng = Number(top?.x);
        resolve(status === maps.services.Status.OK && isKoreanCoordinates(lat, lng) ? { lat, lng } : null);
      });
    } catch {
      clearTimeout(timeout);
      resolve(null);
    }
  });
}

export function kakaoMapLink(facility: WelfareFacility, coordinates = facility.coordinates) {
  if (coordinates && isKoreanCoordinates(coordinates.lat, coordinates.lng)) {
    return `https://map.kakao.com/link/map/${encodeURIComponent(facility.name)},${coordinates.lat},${coordinates.lng}`;
  }
  return `https://map.kakao.com/link/search/${encodeURIComponent(facility.address)}`;
}

export function kakaoDirectionsLink(facility: WelfareFacility, coordinates: Coordinates) {
  return `https://map.kakao.com/link/to/${encodeURIComponent(facility.name)},${coordinates.lat},${coordinates.lng}`;
}
