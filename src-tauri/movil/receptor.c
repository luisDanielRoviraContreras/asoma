// El iPhone, por AirPlay: este Mac aparece en «Duplicar pantalla» y lo que llega sale por la salida estándar.
// SPDX-License-Identifier: GPL-3.0-or-later
//
//   receptor <nombre>     hasta que se cierre la entrada estándar
//   receptor --sonido     comprueba que este Mac sabe abrir el sonido del iPhone
//
// Cada paquete: qué es (1 byte), si es una imagen entera (1), dos de relleno, cuántos bytes vienen (4) y cuándo, en
// microsegundos (8). Números de menor a mayor. Qué puede ser:
//   R ya se le ve · N nombre del móvil · V imagen, H.264 con marcas de inicio · A sonido: velocidad (4 bytes) y muestras de
//   16 bits, izquierda y derecha · E ha dejado de compartir
#include <AudioToolbox/AudioToolbox.h>
#include <math.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "dnssd.h"
#include "logger.h"
#include "raop.h"

enum { RATE = 44100, FRAMES = 480, ELD = 8 };

static pthread_mutex_t door = PTHREAD_MUTEX_INITIALIZER;
static atomic_bool ended, broken;
static atomic_int compression;

static void put(char what, bool key, uint64_t at, const void *head, uint32_t head_len, const void *data, uint32_t len) {
    unsigned char top[16] = {(unsigned char)what, key};
    uint32_t all = head_len + len;
    memcpy(top + 4, &all, 4);
    memcpy(top + 8, &at, 8);
    pthread_mutex_lock(&door);
    fwrite(top, 1, sizeof top, stdout);
    if (head_len) fwrite(head, 1, head_len, stdout);
    if (len) fwrite(data, 1, len, stdout);
    // Nadie escucha: Asoma ya no está.
    if (fflush(stdout)) _exit(0);
    pthread_mutex_unlock(&door);
}

/* Sonido: AAC-ELD, que las páginas no saben abrir */

static AudioConverterRef opener;

static AudioStreamBasicDescription eld(void) {
    return (AudioStreamBasicDescription){.mSampleRate = RATE, .mFormatID = kAudioFormatMPEG4AAC_ELD, .mFramesPerPacket = FRAMES, .mChannelsPerFrame = 2};
}
static AudioStreamBasicDescription plain(void) {
    return (AudioStreamBasicDescription){.mSampleRate = RATE, .mFormatID = kAudioFormatLinearPCM, .mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        .mBytesPerPacket = 4, .mFramesPerPacket = 1, .mBytesPerFrame = 4, .mChannelsPerFrame = 2, .mBitsPerChannel = 16};
}

typedef struct {
    const void *data;
    UInt32 len;
    AudioStreamPacketDescription is;
} One;

static OSStatus feed(AudioConverterRef c, UInt32 *count, AudioBufferList *to, AudioStreamPacketDescription **is, void *from) {
    One *one = from;
    if (!one->data) {
        *count = 0;
        return 1;
    }
    *count = 1;
    to->mBuffers[0] = (AudioBuffer){2, one->len, (void *)one->data};
    one->is = (AudioStreamPacketDescription){0, 0, one->len};
    if (is) *is = &one->is;
    one->data = NULL;
    return 0;
}

/// Un paquete. Devuelve cuántas muestras por lado han salido, o -1.
static int open_sound(const void *data, uint32_t len, int16_t out[FRAMES * 2]) {
    if (!opener) {
        AudioStreamBasicDescription from = eld(), to = plain();
        if (AudioConverterNew(&from, &to, &opener)) return -1;
    }
    One one = {data, len};
    UInt32 frames = FRAMES;
    AudioBufferList list = {1, {{2, FRAMES * 4, out}}};
    OSStatus e = AudioConverterFillComplexBuffer(opener, feed, &one, &frames, &list, NULL);
    if (e && e != 1) {
        AudioConverterReset(opener);
        return -1;
    }
    return (int)frames;
}

static void on_sound(void *cls, raop_ntp_t *ntp, audio_decode_struct *it) {
    // Los que no empiezan así son huecos.
    if (atomic_load(&compression) != ELD || it->data_len < 4 || !strchr("\x8c\x8d\x8e\x80\x81\x82", it->data[0]) || !it->data[0]) return;
    static int16_t out[FRAMES * 2];
    int frames = open_sound(it->data, (uint32_t)it->data_len, out);
    uint32_t rate = RATE;
    if (frames > 0) put('A', false, it->ntp_time_remote / 1000, &rate, 4, out, (uint32_t)frames * 4);
}
static void on_format(void *cls, unsigned char *ct, unsigned short *spf, bool *screen, bool *media, uint64_t *format) {
    atomic_store(&compression, *ct);
}

/* Imagen */

static void on_image(void *cls, raop_ntp_t *ntp, video_decode_struct *it) {
    const unsigned char *d = it->data;
    // Si no se ha podido descifrar, viene marcada con un 1 al principio.
    if (it->is_h265 || it->data_len < 5 || d[0]) return;
    bool key = false;
    for (int i = 0; i + 4 < it->data_len && !key; i++)
        if (!d[i] && !d[i + 1] && d[i + 2] == 1) {
            int kind = d[i + 3] & 31;
            key = kind == 5;
            if (kind == 1) break;
        }
    put('V', key, it->ntp_time_remote / 1000, NULL, 0, d, (uint32_t)it->data_len);
}
static int on_codec(void *cls, video_codec_t codec) { return codec == VIDEO_CODEC_H265 ? -1 : 0; }

/* Quién se conecta y cuándo se va */

static void on_who(void *cls, char *id, char *model, char *name, bool *admit) {
    *admit = true;
    put('N', false, 0, NULL, 0, name, name ? (uint32_t)strlen(name) : 0);
}
static void on_reset(void *cls, reset_type_t type) { atomic_store(&ended, true); }
static void on_lost(void *cls, int reason) { atomic_store(&broken, true); }
static void nothing(void *cls) {}
static void on_volume(void *cls, float volume) {}
static double first_volume(void *cls) { return 0; }
static void on_size(void *cls, float *ws, float *hs, float *w, float *h) {}
static bool known(void *cls, const char *key) { return true; }
static const char *no_word(void *cls, int *len) {
    *len = 0;
    return NULL;
}
static void on_log(void *cls, int level, const char *text) { fprintf(stderr, "%s\n", text); }

static void *until_closed(void *_) {
    char c;
    while (read(0, &c, 1) > 0) {
    }
    _exit(0);
}

/// Siempre la misma para este Mac, e inventada: así el iPhone lo reconoce y no choca con el AirPlay del propio Mac.
static void own_address(char out[6]) {
    char host[256] = "";
    gethostname(host, sizeof host - 1);
    uint64_t h = 1469598103934665603u;
    for (const char *c = host; *c; c++) h = (h ^ (unsigned char)*c) * 1099511628211u;
    for (int i = 0; i < 6; i++) out[i] = (char)(h >> (8 * i));
    out[0] = (char)((out[0] & 0xfc) | 2);
}

static OSStatus feed_plain(AudioConverterRef c, UInt32 *count, AudioBufferList *to, AudioStreamPacketDescription **is, void *from) {
    One *one = from;
    if (!one->data) {
        *count = 0;
        return 1;
    }
    *count = one->len / 4;
    to->mBuffers[0] = (AudioBuffer){2, one->len, (void *)one->data};
    one->data = NULL;
    return 0;
}

/// Un tono, cerrado como lo cierra el iPhone y vuelto a abrir.
static int try_sound(void) {
    AudioStreamBasicDescription from = plain(), to = eld();
    AudioConverterRef shut;
    if (AudioConverterNew(&from, &to, &shut)) return 2;
    static int16_t in[FRAMES * 2], out[FRAMES * 2];
    double loud = 0;
    int packets = 0;
    unsigned char first = 0;
    for (int n = 0; n < 60; n++) {
        for (int i = 0; i < FRAMES; i++) in[2 * i] = in[2 * i + 1] = (int16_t)(12000 * sin(2 * M_PI * 440 * (n * FRAMES + i) / RATE));
        unsigned char small[2048];
        AudioBufferList list = {1, {{2, sizeof small, small}}};
        AudioStreamPacketDescription is;
        UInt32 count = 1;
        // Aquí un «paquete» de entrada es una muestra: se dan de golpe todas las que pide.
        One one = {in, sizeof in};
        OSStatus e = AudioConverterFillComplexBuffer(shut, feed_plain, &one, &count, &list, &is);
        if ((e && e != 1) || !count) continue;
        first = small[0];
        int frames = open_sound(small, list.mBuffers[0].mDataByteSize, out);
        if (frames < 0) return 3;
        packets++;
        if (n > 20)
            for (int i = 0; i < frames; i++) loud += fabs((double)out[2 * i]);
    }
    fprintf(stderr, "paquetes %d, primer byte %02x, volumen medio %.0f\n", packets, first, loud / (39 * FRAMES));
    return loud / (39 * FRAMES) > 5000 ? 0 : 4;
}
int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "--sonido")) return try_sound();
    const char *name = argc > 1 ? argv[1] : "Asoma";
    signal(SIGPIPE, SIG_IGN);

    char address[6], id[18];
    own_address(address);
    const unsigned char *a = (const unsigned char *)address;
    snprintf(id, sizeof id, "%02X:%02X:%02X:%02X:%02X:%02X", a[0], a[1], a[2], a[3], a[4], a[5]);

    int e = 0;
    dnssd_t *seen = dnssd_init(name, (int)strlen(name), address, 6, &e, 0);
    if (!seen || e) return fprintf(stderr, "sin Bonjour: %d\n", e), 1;
    // Imagen y sonido, sin vídeos sueltos de internet ni H.265.
    for (int bit = 0; bit < 32; bit++) dnssd_set_airplay_features(seen, bit, (0x527FFEE6u >> bit) & 1);
    dnssd_set_airplay_features(seen, 42, 0);

    raop_callbacks_t on = {
        .audio_process = on_sound, .video_process = on_image, .video_pause = nothing, .video_resume = nothing, .conn_feedback = nothing,
        .conn_reset = on_lost, .video_reset = on_reset, .conn_init = nothing, .conn_destroy = nothing, .audio_flush = nothing,
        .video_flush = nothing, .audio_set_client_volume = first_volume, .audio_set_volume = on_volume, .audio_get_format = on_format,
        .video_report_size = on_size, .report_client_request = on_who, .check_register = known, .passwd = no_word, .video_set_codec = on_codec,
    };
    raop_t *raop = raop_init(&on);
    if (!raop) return 1;
    raop_set_log_callback(raop, on_log, NULL);
    raop_set_log_level(raop, getenv("RECEPTOR_TODO") ? LOGGER_DEBUG : LOGGER_INFO);
    if (raop_init2(raop, 0, id, "")) return 1;
    raop_set_plist(raop, "width", 2560);
    raop_set_plist(raop, "height", 1440);
    raop_set_plist(raop, "refreshRate", 60);
    raop_set_plist(raop, "maxFPS", 60);
    unsigned short none[3] = {0}, port = 0;
    raop_set_tcp_ports(raop, none);
    raop_set_udp_ports(raop, none);
    raop_start_httpd(raop, &port);
    raop_set_port(raop, port);
    raop_set_dnssd(raop, seen);
    if ((e = dnssd_register_raop(seen, port)) || (e = dnssd_register_airplay(seen, port))) return fprintf(stderr, "no se puede anunciar: %d\n", e), 1;

    pthread_t watch;
    pthread_create(&watch, NULL, until_closed, NULL);
    put('R', false, 0, NULL, 0, NULL, 0);

    // Los avisos llegan desde los hilos de cada conexión: cerrarlas desde ahí se quedaría esperándose a sí mismo.
    for (;;) {
        usleep(100 * 1000);
        bool lost = atomic_exchange(&broken, false), over = atomic_exchange(&ended, false);
        if (!lost && !over) continue;
        put('E', false, 0, NULL, 0, NULL, 0);
        if (lost) raop_stop_httpd(raop);
        raop_remove_known_connections(raop);
        if (lost) {
            port = raop_get_port(raop);
            raop_start_httpd(raop, &port);
            raop_set_port(raop, port);
        }
    }
}
