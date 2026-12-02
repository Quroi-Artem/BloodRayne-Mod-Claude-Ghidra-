// grab.exe <video> <outdir> <every_seconds> [max_frames] [scale]  -> BMP frames via Media Foundation
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <stdio.h>
#include <vector>
#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfreadwrite.lib")
#pragma comment(lib, "mfuuid.lib")
static void saveBmp(const wchar_t* fn, const BYTE* px, int w, int h, int stride, int sc)
{
	const int W = w / sc, H = h / sc, rs = (W * 3 + 3) & ~3;
	std::vector<BYTE> d(rs * H);
	for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
		int r = 0, g = 0, b = 0;
		for (int j = 0; j < sc; j++) for (int i = 0; i < sc; i++) { const BYTE* p = px + (y * sc + j) * stride + (x * sc + i) * 4; b += p[0]; g += p[1]; r += p[2]; }
		BYTE* o = &d[(H - 1 - y) * rs + x * 3]; const int n = sc * sc; o[0] = b / n; o[1] = g / n; o[2] = r / n;
	}
	BITMAPFILEHEADER fh = { 0x4D42, (DWORD)(54 + d.size()), 0, 0, 54 }; BITMAPINFOHEADER ih = { 40, W, H, 1, 24, 0, (DWORD)d.size() };
	FILE* f = _wfopen(fn, L"wb"); if (!f) return; fwrite(&fh, 14, 1, f); fwrite(&ih, 40, 1, f); fwrite(d.data(), d.size(), 1, f); fclose(f);
}
int wmain(int argc, wchar_t** argv)
{
	if (argc < 4) return 1;
	const double every = _wtof(argv[3]); const int maxN = argc > 4 ? _wtoi(argv[4]) : 100, sc = argc > 5 ? _wtoi(argv[5]) : 2;
	CoInitializeEx(nullptr, COINIT_MULTITHREADED); MFStartup(MF_VERSION);
	IMFAttributes* at = nullptr; MFCreateAttributes(&at, 1); at->SetUINT32(MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
	IMFSourceReader* rd = nullptr; HRESULT hr = MFCreateSourceReaderFromURL(argv[1], at, &rd); if (FAILED(hr)) { printf("open failed %08X\n", hr); return 2; }
	IMFMediaType* mt = nullptr; MFCreateMediaType(&mt); mt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video); mt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
	hr = rd->SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, mt); if (FAILED(hr)) { printf("format failed %08X\n", hr); return 3; }
	IMFMediaType* cur = nullptr; rd->GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM, &cur); UINT32 w = 0, h = 0; MFGetAttributeSize(cur, MF_MT_FRAME_SIZE, &w, &h);
	printf("video %ux%u\n", w, h);
	double next = 0; int n = 0;
	while (n < maxN) {
		DWORD fl = 0; LONGLONG ts = 0; IMFSample* s = nullptr;
		if (FAILED(rd->ReadSample(MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, nullptr, &fl, &ts, &s)) || (fl & MF_SOURCE_READERF_ENDOFSTREAM)) break;
		if (!s) continue;
		const double t = ts / 1e7;
		if (t >= next) {
			IMFMediaBuffer* b = nullptr; s->ConvertToContiguousBuffer(&b); BYTE* p = nullptr; LONG pitch = 0; IMF2DBuffer* b2 = nullptr; DWORD len = 0;
			b->Lock(&p, nullptr, &len); pitch = argc > 6 ? _wtoi(argv[6]) : (LONG)(len / h); if (n == 0) printf("buffer %lu bytes, pitch %ld\n", len, pitch);
			wchar_t fn[MAX_PATH]; swprintf_s(fn, L"%s\\f%03d_%06.2f.bmp", argv[2], n, t); saveBmp(fn, p, w, h, pitch, sc);
			if (b2) { b2->Unlock2D(); b2->Release(); } else b->Unlock(); b->Release(); n++; next = t + every;
		}
		s->Release();
	}
	printf("%d frames\n", n); return 0;
}


