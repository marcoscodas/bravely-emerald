#ifndef IO_H_
#define IO_H_

#include <string>

#define CHUNK_SIZE 4096

std::string ResolveOverlayPath(const std::string &path);
char *ReadFileToBuffer(const char *filename, bool isStdin, long *size);

#endif // IO_H_
