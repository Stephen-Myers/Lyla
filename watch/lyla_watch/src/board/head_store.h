#pragma once
#include <cstdint>

#include "../core/head_pack.h"
#include "pins.h"

/// Finds the image pack that `npm run watch:head` copied to the watch. False if there is no usable one.
bool headStoreBegin(HeadPack& pack);
/// Unpacks a picture into its place on a SCREEN_W x SCREEN_H buffer. One task at a time.
bool headDraw(const PictureRef& picture, uint16_t* screen);
