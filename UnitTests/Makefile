NAME=UnitTests
CPPSRC:=$(wildcard *.cpp)

all:
	${CXX} -o unittests.bin ${CPPSRC} ${INCLUDE} ${CXXFLAGS} ${LIBS} -laddressutil -lcryptoutil -lsecp256k1 -lutil
	mkdir -p $(BINDIR)
	cp unittests.bin $(BINDIR)/unittests

clean:
	rm -rf unittests.bin
