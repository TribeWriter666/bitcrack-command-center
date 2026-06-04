#include "CudaAtomicList.h"
#include "CudaAtomicList.cuh"

#include <stdio.h>

#include <cuda.h>
#include <cuda_runtime.h>

static __constant__ void *_LIST_BUF[1];
static __constant__ unsigned int *_LIST_SIZE[1];
static __constant__ unsigned int _LIST_MAX[1];


__device__ void atomicListAdd(void *info, unsigned int size)
{
	unsigned int count = atomicAdd(_LIST_SIZE[0], 1);
	if(count >= _LIST_MAX[0]) {
		return;
	}

	unsigned char *ptr = (unsigned char *)(_LIST_BUF[0]) + count * size;

	memcpy(ptr, info, size);
}

static cudaError_t setListPtr(void *ptr, unsigned int *numResults, unsigned int maxItems)
{
	cudaError_t err = cudaMemcpyToSymbol(_LIST_BUF, &ptr, sizeof(void *));

	if(err) {
		return err;
	}

	err = cudaMemcpyToSymbol(_LIST_SIZE, &numResults, sizeof(unsigned int *));
	if(err) {
		return err;
	}

	err = cudaMemcpyToSymbol(_LIST_MAX, &maxItems, sizeof(unsigned int));

	return err;
}


cudaError_t CudaAtomicList::init(unsigned int itemSize, unsigned int maxItems)
{
	_itemSize = itemSize;
	_maxSize = maxItems;

	// The number of results found in the most recent kernel run
	_countHostPtr = NULL;
	cudaError_t err = cudaHostAlloc(&_countHostPtr, sizeof(unsigned int), cudaHostAllocMapped);
	if(err) {
		goto end;
	}

	// Number of items in the list
	_countDevPtr = NULL;
	err = cudaHostGetDevicePointer(&_countDevPtr, _countHostPtr, 0);
	if(err) {
		goto end;
	}
	*_countHostPtr = 0;

	// Storage for results data
	_hostPtr = NULL;
	err = cudaHostAlloc(&_hostPtr, itemSize * maxItems, cudaHostAllocMapped);
	if(err) {
		goto end;
	}

	// Storage for results data (device to host pointer)
	_devPtr = NULL;
	err = cudaHostGetDevicePointer(&_devPtr, _hostPtr, 0);

	if(err) {
		goto end;
	}

	err = setListPtr(_devPtr, _countDevPtr, _maxSize);

end:
	if(err) {
		cudaFreeHost(_countHostPtr);
		_countHostPtr = NULL;
		_countDevPtr = NULL;

		cudaFreeHost(_hostPtr);
		_hostPtr = NULL;
		_devPtr = NULL;
	}

	return err;
}

unsigned int CudaAtomicList::size()
{
	if(_countHostPtr == NULL) {
		return 0;
	}

	return *_countHostPtr > _maxSize ? _maxSize : *_countHostPtr;
}

void CudaAtomicList::clear()
{
	*_countHostPtr = 0;
}

unsigned int CudaAtomicList::read(void *ptr, unsigned int count)
{
	unsigned int available = size();
	if(count >= available) {
		count = available;
	}
	if(count == 0 || _hostPtr == NULL) {
		return 0;
	}

	memcpy(ptr, _hostPtr, count * _itemSize);

	return count;
}

void CudaAtomicList::cleanup()
{
	if(_countHostPtr != NULL) {
		cudaFreeHost(_countHostPtr);
		_countHostPtr = NULL;
	}
	_countDevPtr = NULL;

	if(_hostPtr != NULL) {
		cudaFreeHost(_hostPtr);
		_hostPtr = NULL;
	}
	_devPtr = NULL;
	_itemSize = 0;
	_maxSize = 0;
}