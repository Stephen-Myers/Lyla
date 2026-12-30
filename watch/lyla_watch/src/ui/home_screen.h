#pragma once
#include <string>

enum class OrbMood { Idle, Listening, Thinking, Speaking };

/// The first screen: time, date, battery, and Lyla's head. An orb stands in for her when the watch has
/// no pictures of her.
/// `onPullDown` is a swipe down anywhere.
void homeBegin(void (*onTap)(), void (*onPullDown)());
void homeUpdate(const std::string& time, const std::string& date, const std::string& battery);
/// Four lines of `caption` show at once; the rest can be scrolled to.
void homeSetOrb(OrbMood mood, const std::string& caption);
